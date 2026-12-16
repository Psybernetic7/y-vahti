"""The Yövahti engine: Detections in, Stages and Pole commands out.

A Track lying or sitting still runs on the timed alarm rule in alarm.py; a Wandering one builds its Freeze-Risk
Score from the local wind chill, as before.

It never reads the wall clock (ADR 0001): every call takes `now` from the caller,
so live, sped-up demo and replay all run this same code.
"""

import itertools
import math
import secrets
from collections import deque
from dataclasses import dataclass, field, replace
from datetime import datetime

from pyproj import Transformer

from yovahti.alarm import StillSpell
from yovahti.coldmap import BUILDING_HEIGHT_M, CELL_M, ColdMap, Obstacle, stall_obstacle, wind_dir_moved
from yovahti.contracts import (
    AmbientWeather,
    ColdMapForecast,
    ColdMapGrid,
    Concern,
    GuidedRoute,
    IceBanner,
    Incident,
    LightCommand,
    LightMode,
    LiveState,
    OperatorAction,
    OperatorDecision,
    Posture,
    SensorEvent,
    Stage,
    Stall,
    VoicePrompt,
    WeatherMode,
)
from yovahti.forecast import (
    DEFAULT_HOURS,
    ShelterCache,
    Zone,
    cold_snap,
    corrected,
    forecast,
    forecast_step_at,
    seam_c,
    steps_ahead,
    weather_at,
)
from yovahti.ice import Fetched, IceWatch, PedestrianWarning, RoadReading, refreeze_at
from yovahti.notices import zone_at
from yovahti.poles import Pole, nearest_pole
from yovahti.routing import Building, Route, RoutePlanner
from yovahti.warm_places import WarmPlace, is_open
from yovahti.weather import ForecastStep, Weather, wind_chill_c

_to_3067 = Transformer.from_crs(4326, 3067, always_xy=True)


@dataclass(frozen=True)
class Params:
    # Tracking
    match_gate_m: float = 3.0  # a Detection this close to a Track's last position continues it
    match_window_s: float = 10.0  # ...if that Track was seen this recently
    forget_after_s: float = 60.0  # unseen this long: the Track is dropped and forgotten
    # Concern
    still_motion: float = 0.15  # motion_level below this counts as barely moving
    wander_window_s: float = 120.0
    wander_min_path_m: float = 15.0  # walked at least this far within the window...
    wander_max_straightness: float = 0.35  # ...but ended up no more than this fraction of it away
    path_step_m: float = 1.0  # movements smaller than this are sensor jitter
    # Freeze-Risk Score of a Wandering Track, points per minute at cold_factor 1 (wind chill -20 °C). Lying or
    # sitting still is timed instead (alarm.py)
    wandering_rate: float = 3.0
    recovery_rate: float = 8.0
    # Stage thresholds of the Wandering score
    check_in_at: float = 40.0
    patrol_alert_at: float = 75.0
    hysteresis: float = 10.0  # drop a Stage only once the score is this far below its threshold
    # Guided Route
    stray_m: float = 10.0  # re-plan once another Pole is this much closer than the route's next one
    arrive_m: float = 15.0  # this close to the Warm Place counts as reaching it
    square_edge_m: float = 60.0  # this far from every Pole counts as having left the square
    guide_pulse_hz: float = 1.0


def cold_factor(wind_chill: float) -> float:
    """How fast cold builds risk: 0 at +5 °C wind chill, 1 at -20 °C, capped at 3."""
    return min(max((5.0 - wind_chill) / 25.0, 0.0), 3.0)


_STAGE_ORDER = [Stage.NORMAL, Stage.CHECK_IN, Stage.PATROL_ALERT]


@dataclass
class Track:
    track_id: str
    pole_id: str
    lon: float
    lat: float
    e: float
    n: float
    posture: Posture
    motion_level: float
    breathing_bpm: float | None
    last_seen: datetime
    path: deque[tuple[datetime, float, float]] = field(default_factory=deque)
    score: float = 0.0  # the Wandering score
    score_stage: Stage = Stage.NORMAL  # the Stage the Wandering score has reached
    spell: StillSpell | None = None  # while lying or sitting still, until the Track gets up
    stage: Stage = Stage.NORMAL
    concern: Concern | None = None  # current behaviour; None when neither Immobile nor Wandering
    last_concern: Concern | None = None  # kept while the score winds down
    voiced: bool = False
    patrol_requested: bool = False
    route: Route | None = None
    reached: WarmPlace | None = None  # where a Guided Route brought them, while they stay near it


class Engine:
    def __init__(
        self,
        weather: Weather,
        params: Params | None = None,
        poles: list[Pole] | None = None,
        planner: RoutePlanner | None = None,
        buildings: list[Building] | None = None,
        scenery: list[Obstacle] | None = None,
        zones: list[Zone] | None = None,
    ):
        self.weather = weather
        self.weather_mode = WeatherMode.FIXED
        self.weather_observed_at: datetime | None = None
        self.params = params or Params()
        self.poles = poles or []  # without Poles, a Track's Pole is whichever one last saw it
        self.planner = planner  # without one there are no Guided Routes
        self.tracks: dict[str, Track] = {}
        self._sensor_ids: dict[tuple[str, str], str] = {}  # (pole_id, sensor_track_id) -> track_id
        self._last_step: datetime | None = None
        # The Cold Map: buildings and market scenery are fixed, stalls come with the layout, wind with the weather
        self._buildings = [Obstacle(b.edges, b.height_m or BUILDING_HEIGHT_M) for b in buildings or []]
        self._buildings += scenery or []  # the market around its stalls: cabins, saunas, attractions, fences
        self._stalls: list[Obstacle] = []
        self.cold_map: ColdMap | None = None
        self.cold_map_version = 0
        self._rebuild_cold_map()
        self.zones = zones or []  # for the forecast; without any it is square-wide only
        self._shelter_cache = ShelterCache(self._bounds(), self._buildings, self.zones)  # the forecast's own maps
        self.forecast_scenario: list[ForecastStep] | None = None  # a scripted demo forecast, in place of FMI's
        self.ice = IceWatch()

    def reset(self) -> None:
        """Forget every Track, the forecast scenario and the ice banner's hold (the demo's Reset button)."""
        self.tracks.clear()
        self._sensor_ids.clear()
        self.end_cold_snap()

    def start_cold_snap(self, now: datetime) -> None:
        """Run the scripted cold snap from `now` in place of FMI's forecast, until reset.

        The caller also feeds its weather in through `set_weather`, from `cold_snap_weather` (ADR 0001).
        """
        self.forecast_scenario = cold_snap(now)

    def end_cold_snap(self) -> None:
        """Stop the scripted cold snap, and the ice banner's holds, which it may have raised."""
        self.forecast_scenario = None
        self.ice.reset()

    def cold_snap_weather(self, now: datetime) -> Weather | None:
        """The cold snap's Ambient Weather at `now`, between its hours; None when it isn't running."""
        return None if self.forecast_scenario is None else weather_at(self.forecast_scenario, now)

    def set_weather(
        self, weather: Weather, mode: WeatherMode = WeatherMode.FIXED, observed_at: datetime | None = None
    ) -> None:
        """Take new Ambient Weather from the caller; the engine never fetches it (ADR 0001)."""
        changed = weather != self.weather
        self.weather, self.weather_mode, self.weather_observed_at = weather, mode, observed_at
        if self.cold_map is not None and wind_dir_moved(weather.wind_dir_deg, self.cold_map.wind_dir_deg):
            self._rebuild_cold_map()  # bumps the version
        elif changed:
            self.cold_map_version += 1  # same shelter, new values

    def set_stalls(self, stalls: list[Stall]) -> None:
        """The stalls in the current site layout; they shelter the wind like buildings do."""
        self._stalls = [stall_obstacle(s) for s in stalls]
        self._rebuild_cold_map()
        self._shelter_cache = ShelterCache(self._bounds(), self._buildings + self._stalls, self.zones)

    def _rebuild_cold_map(self) -> None:
        """Shelter factors from the obstacles and the wind direction. Without Poles there is no grid."""
        bounds = self._bounds()
        if bounds is not None:
            self.cold_map = ColdMap(bounds, self._buildings + self._stalls, self.weather.wind_dir_deg)
        self.cold_map_version += 1

    def _bounds(self) -> tuple[float, float, float, float] | None:
        """The Poles' bounding box, which the Cold Map grid covers with a margin; None without Poles."""
        if not self.poles:
            return None
        return (
            min(p.e for p in self.poles),
            min(p.n for p in self.poles),
            max(p.e for p in self.poles),
            max(p.n for p in self.poles),
        )

    def cold_map_grid(self) -> ColdMapGrid | None:
        """The Cold Map for the viewer; None without Poles, since there is no grid then."""
        cold_map = self.cold_map
        if cold_map is None:
            return None
        return ColdMapGrid(
            crs="EPSG:3067",
            origin_e_m=cold_map.origin[0],
            origin_n_m=cold_map.origin[1],
            cell_size_m=CELL_M,
            rows=cold_map.rows,
            cols=cold_map.cols,
            wind_chill_c=cold_map.wind_chill_values(self.weather),
            version=self.cold_map_version,
            weather=AmbientWeather(
                temp_c=self.weather.temp_c, wind_ms=self.weather.wind_ms, wind_dir_deg=self.weather.wind_dir_deg % 360
            ),
        )

    def _observed(self) -> tuple[Weather, datetime] | None:
        """The live observation and its time, for the forecast's seam; None in fixed mode or during a scenario."""
        if self.forecast_scenario is None and self.weather_mode is WeatherMode.LIVE and self.weather_observed_at:
            return self.weather, self.weather_observed_at
        return None

    def cold_map_forecast(
        self,
        steps: list[ForecastStep],
        now: datetime,
        hours: int = DEFAULT_HOURS,
        fetched_at: datetime | None = None,
        scenario: bool = False,
    ) -> ColdMapForecast:
        """The Cold Map forecast from the caller's forecast hours. It never touches the live Cold Map."""
        return forecast(steps, self._shelter_cache, now, hours, self._observed(), fetched_at, scenario)

    def ice_banner(
        self,
        now: datetime,
        warnings: Fetched[list[PedestrianWarning]] | None,
        road: Fetched[RoadReading] | None,
        steps: list[ForecastStep],
        forecast_fetched_at: datetime | None,
        scenario: bool = False,
    ) -> IceBanner:
        """The square-wide ice banner; the forecast rule runs on the same corrected hours as the forecast."""
        seam = seam_c(steps, self._observed(), now)
        hours = [(s.time, corrected(s, seam, now, scenario).temp_c, s.precipitation_mm) for s in steps]
        name = "Our forecast rule, on the demo scenario" if scenario else "Our forecast rule"
        return self.ice.banner(now, warnings, road, refreeze_at(hours, now), forecast_fetched_at, name)

    def forecast_cold_map_grid(
        self, steps: list[ForecastStep], now: datetime, at: datetime, scenario: bool = False
    ) -> ColdMapGrid | None:
        """The Cold Map for the forecast hour at `at`, in the live grid's shape; None without Poles or that hour."""
        step = forecast_step_at(steps_ahead(steps, now), at)
        if step is None:
            return None
        weather = corrected(step, seam_c(steps, self._observed(), now), now, scenario)
        cold_map = self._shelter_cache.shelter(weather.wind_dir_deg).cold_map
        if cold_map is None:
            return None
        return ColdMapGrid(
            crs="EPSG:3067",
            origin_e_m=cold_map.origin[0],
            origin_n_m=cold_map.origin[1],
            cell_size_m=CELL_M,
            rows=cold_map.rows,
            cols=cold_map.cols,
            wind_chill_c=cold_map.wind_chill_values(weather),
            version=self.cold_map_version,
            weather=AmbientWeather(
                temp_c=round(weather.temp_c, 1), wind_ms=round(weather.wind_ms, 1), wind_dir_deg=weather.wind_dir_deg
            ),
        )

    def track_facts(self, track_id: str) -> tuple[str | None, datetime | None]:
        """A Track's zone name (None outside the zones, or if the Track is gone) and since when it has been lying
        or sitting still (None if it isn't), for the patrol notices."""
        t = self.tracks.get(track_id)
        if t is None:
            return None, None
        zone = zone_at(self.zones, t.e, t.n)
        return (zone.name if zone else None), (t.spell.started if t.spell else None)

    def _local_wind_chill(self, e: float, n: float) -> float:
        if self.cold_map is None:
            return wind_chill_c(self.weather.temp_c, self.weather.wind_ms)
        return self.cold_map.wind_chill_c(e, n, self.weather)

    # --- input -----------------------------------------------------------------

    def ingest(self, event: SensorEvent, now: datetime) -> None:
        p = self.params
        claimed: set[str] = set()
        for d in event.detections:
            e, n = _to_3067.transform(d.lon, d.lat)
            key = (event.pole_id, d.sensor_track_id)
            track = self.tracks.get(self._sensor_ids.get(key, ""))
            if track is None or track.track_id in claimed:
                track = self._nearest(e, n, now, exclude=claimed)
            if track is None:
                track = Track(
                    track_id=f"trk_{secrets.token_hex(2)}",
                    pole_id=event.pole_id,
                    lon=d.lon,
                    lat=d.lat,
                    e=e,
                    n=n,
                    posture=d.posture,
                    motion_level=d.motion_level,
                    breathing_bpm=d.breathing_bpm,
                    last_seen=now,
                )
                self.tracks[track.track_id] = track
            claimed.add(track.track_id)
            self._sensor_ids[key] = track.track_id
            pole = nearest_pole(self.poles, e, n)
            track.pole_id = pole.pole_id if pole else event.pole_id
            track.lon, track.lat, track.e, track.n = d.lon, d.lat, e, n
            track.posture, track.motion_level, track.breathing_bpm = d.posture, d.motion_level, d.breathing_bpm
            track.last_seen = now
            track.path.append((now, e, n))
            while (now - track.path[0][0]).total_seconds() > p.wander_window_s:
                track.path.popleft()

    def operator_action(self, action: OperatorAction) -> bool:
        """Apply the Operator's decision. False if the Track no longer exists."""
        track = self.tracks.get(action.track_id)
        if track is None:
            return False
        if action.decision is OperatorDecision.CONFIRM:
            track.patrol_requested = True
        else:  # the Operator judged it a false alarm: start building risk, and any still spell, again from zero
            track.score, track.stage, track.voiced, track.patrol_requested = 0.0, Stage.NORMAL, False, False
            track.score_stage, track.spell = Stage.NORMAL, None
        return True

    # --- one tick --------------------------------------------------------------

    def step(self, now: datetime) -> LiveState:
        p = self.params
        dt_min = 0.0 if self._last_step is None else max((now - self._last_step).total_seconds(), 0.0) / 60
        self._last_step = now

        for tid in [t.track_id for t in self.tracks.values() if (now - t.last_seen).total_seconds() > p.forget_after_s]:
            del self.tracks[tid]
        self._sensor_ids = {k: v for k, v in self._sensor_ids.items() if v in self.tracks}

        incidents: list[Incident] = []
        voice: list[VoicePrompt] = []
        lights: dict[str, tuple[float, LightCommand]] = {}
        for t in self.tracks.values():
            wc = self._local_wind_chill(t.e, t.n)
            t.concern = self._concern(t)
            if t.concern is not None:
                t.last_concern = t.concern
            check_in = self._still_spell(t, now, wc)
            rate = {
                Concern.IMMOBILE: 0.0,  # timed by the still spell instead
                Concern.WANDERING: p.wandering_rate * cold_factor(wc),
                # Someone following the lights is still out in the cold: hold the score, or the route
                # would end with the Incident before they reach the Warm Place.
                None: 0.0 if t.route else -p.recovery_rate,
            }[t.concern]
            t.score = min(max(t.score + rate * dt_min, 0.0), 100.0)
            t.score_stage = self._stage(t.score, t.score_stage)
            spell_stage = t.spell.stage if t.spell else Stage.NORMAL
            t.stage = max(t.score_stage, spell_stage, key=_STAGE_ORDER.index)
            t.route = self._guide(t, now)

            if t.stage is Stage.NORMAL:
                t.voiced = t.patrol_requested = False
                continue
            if check_in or not t.voiced:  # every Check-in of a still spell asks again
                voice.append(VoicePrompt(pole_id=t.pole_id, message="Hei, oletko kunnossa? Are you okay?"))
                t.voiced = True
            cmd = LightCommand(pole_id=t.pole_id, brightness=100, color="warm_amber", mode=LightMode.STEADY)
            if t.pole_id not in lights or lights[t.pole_id][0] < t.score:
                lights[t.pole_id] = (t.score, cmd)
            incidents.append(
                Incident(
                    track_id=t.track_id,
                    nearest_pole_id=t.pole_id,
                    lon=t.lon,
                    lat=t.lat,
                    posture=t.posture,
                    concern=Concern.IMMOBILE if t.spell else t.last_concern or Concern.IMMOBILE,
                    freeze_risk_score=round(max(t.score, t.spell.score if t.spell else 0.0), 1),
                    stage=t.stage,
                    local_wind_chill_c=round(wc, 1),
                    guided_route=GuidedRoute(warm_place_name=t.route.place.name, pole_ids=list(t.route.pole_ids))
                    if t.route
                    else None,
                    patrol_requested=t.patrol_requested,
                    recommended_action=self._action_text(t),
                )
            )

        # Guiding only uses Poles that nobody needs for a check-in light
        for t in self.tracks.values():
            for pole_id in t.route.pole_ids if t.route else ():
                cmd = LightCommand(
                    pole_id=pole_id,
                    brightness=90,
                    color="warm_amber",
                    mode=LightMode.PULSE_GUIDE,
                    pulse_hz=p.guide_pulse_hz,
                )
                lights.setdefault(pole_id, (t.score, cmd))

        incidents.sort(key=lambda i: -i.freeze_risk_score)
        return LiveState(
            timestamp=now,
            ambient_temp_c=self.weather.temp_c,
            wind_ms=self.weather.wind_ms,
            wind_dir_deg=self.weather.wind_dir_deg % 360,
            weather_mode=self.weather_mode,
            weather_observed_at=self.weather_observed_at,
            cold_map_version=self.cold_map_version,
            active_incidents=incidents,
            light_commands=[cmd for _, cmd in lights.values()],
            voice_prompts=voice,
            forecast_scenario=self.forecast_scenario is not None,
        )

    # --- helpers ---------------------------------------------------------------

    @staticmethod
    def _still_spell(t: Track, now: datetime, wind_chill: float) -> bool:
        """Start, move on or end the Track's still spell; True when a Check-in is due now."""
        if t.posture not in (Posture.LYING, Posture.SITTING):
            t.spell = None  # up on their feet: the spell is over
            return False
        if t.spell is None:
            # Lying starts the timer whatever the movement (a seizure is no all-clear); sitting only once still
            if t.posture is not Posture.LYING and t.concern is not Concern.IMMOBILE:
                return False
            t.spell = StillSpell.begin(now, t.posture)
        check_in, ended = t.spell.advance(now, t.posture, t.motion_level, wind_chill)
        if ended:
            t.spell = None
        return check_in

    def _nearest(self, e: float, n: float, now: datetime, exclude: set[str]) -> Track | None:
        p = self.params
        best, best_d = None, p.match_gate_m
        for t in self.tracks.values():
            if t.track_id in exclude or (now - t.last_seen).total_seconds() > p.match_window_s:
                continue
            d = math.hypot(t.e - e, t.n - n)
            if d <= best_d:
                best, best_d = t, d
        return best

    def _concern(self, t: Track) -> Concern | None:
        p = self.params
        # Sitting still counts too: someone cold but alright keeps shifting to stay warm (GLOSSARY: Immobile)
        if t.posture in (Posture.LYING, Posture.SITTING) and t.motion_level < p.still_motion:
            return Concern.IMMOBILE
        if len(t.path) >= 3:
            # Count only moves of at least path_step_m, so sensor jitter around a still body isn't "walking"
            pts = [t.path[0]]
            for q in t.path:
                if math.hypot(q[1] - pts[-1][1], q[2] - pts[-1][2]) >= p.path_step_m:
                    pts.append(q)
            walked = sum(math.hypot(b[1] - a[1], b[2] - a[2]) for a, b in itertools.pairwise(pts))
            net = math.hypot(t.path[-1][1] - t.path[0][1], t.path[-1][2] - t.path[0][2])
            if walked >= p.wander_min_path_m and net <= p.wander_max_straightness * walked:
                return Concern.WANDERING
        return None

    def _stage(self, score: float, current: Stage) -> Stage:
        p = self.params
        target = (
            Stage.PATROL_ALERT
            if score >= p.patrol_alert_at
            else Stage.CHECK_IN
            if score >= p.check_in_at
            else Stage.NORMAL
        )
        if _STAGE_ORDER.index(target) >= _STAGE_ORDER.index(current):
            return target
        threshold = p.patrol_alert_at if current is Stage.PATROL_ALERT else p.check_in_at
        return target if score < threshold - p.hysteresis else current

    def _guide(self, t: Track, now: datetime) -> Route | None:
        """Start, keep, re-plan or end the Track's Guided Route."""
        p = self.params
        here = nearest_pole(self.poles, t.e, t.n, p.square_edge_m)
        if self.planner is None or here is None or t.stage is Stage.NORMAL or t.last_concern is not Concern.WANDERING:
            return None

        def metres_to(spot: Pole | WarmPlace) -> float:
            return math.hypot(spot.e - t.e, spot.n - t.n)

        route = t.route
        if route and metres_to(route.place) <= p.arrive_m:
            t.reached = route.place
        if t.reached and metres_to(t.reached) <= 2 * p.arrive_m and is_open(t.reached, now):
            return None
        t.reached = None
        if route and is_open(route.place, now):
            if here.pole_id in route.pole_ids:  # on the way: drop the Poles already passed
                return replace(route, pole_ids=route.pole_ids[route.pole_ids.index(here.pole_id) :])
            if metres_to(self.planner.poles[route.pole_ids[0]]) - metres_to(here) <= p.stray_m:
                return route
        return self.planner.plan(here.pole_id, now, keep=route.place if route else None)

    @staticmethod
    def _action_text(t: Track) -> str:
        guiding = f" Guiding to {t.route.place.name}." if t.route else ""
        if t.stage is Stage.CHECK_IN:
            return f"Checking in by voice at {t.pole_id}.{guiding}"
        if t.patrol_requested:
            return f"Patrol on the way to {t.pole_id}.{guiding}"
        return f"Send a Patrol to {t.pole_id} (E {t.e:.0f}, N {t.n:.0f}); confirm before calling 112.{guiding}"
