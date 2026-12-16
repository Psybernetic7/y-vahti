"""HTTP and WebSocket surface around one Engine. The app owns the Ambient Weather and hands it to the engine."""

import asyncio
import contextlib
import json
import logging
import os
import urllib.request
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from yovahti.alarm import StillSpell
from yovahti.clock import ScaledClock
from yovahti.contracts import (
    ColdMapForecast,
    ColdMapGrid,
    Concern,
    DemoScenario,
    DemoSpeed,
    DemoWeather,
    IceBanner,
    LiveState,
    NoticeAssumptions,
    OperatorAction,
    PatrolNotices,
    Posture,
    ScenarioName,
    SensorEvent,
    SiteLayout,
    Stage,
    WeatherMode,
)
from yovahti.engine import Engine
from yovahti.fmi import FMI_FORECAST_URL, FMI_URL, FORECAST_POLL_S, POLL_S, parse_fmi, parse_fmi_forecast
from yovahti.forecast import DEFAULT_HOURS, MAX_HOURS, load_zones
from yovahti.ice import (
    CAP_FEED_URL,
    CAP_POLL_S,
    DIGITRAFFIC_USER,
    ROAD_POLL_S,
    ROAD_STATION_URL,
    Fetched,
    PedestrianWarning,
    RoadReading,
    parse_cap_feed,
    parse_road_station,
)
from yovahti.layout import LAYOUT_FILE, check_layout, load_layout, load_market_scenery, save_layout
from yovahti.noticeboard import NoticeBoard, TrackFacts
from yovahti.notices import PLAN_HOURS, Settings, plan, shift_start
from yovahti.poles import POLES_FILE, load_poles
from yovahti.routing import RoutePlanner, load_buildings
from yovahti.scenarios import ScenarioSource
from yovahti.warm_places import WARM_PLACES_FILE, load_warm_places
from yovahti.weather import FIXED_WEATHER, ForecastStep, Weather

TICK_WALL_S = 1.0  # how often clients get a LiveState, in real seconds, whatever the clock speed

clock = ScaledClock(start=datetime.now(UTC), speed=1.0)  # speed 1 = real time
poles = load_poles()
buildings = load_buildings()
engine = Engine(
    FIXED_WEATHER,
    poles=poles,
    planner=RoutePlanner(poles, load_warm_places(), buildings),
    buildings=buildings,
    scenery=load_market_scenery(),
    zones=load_zones(),
)
scenarios = ScenarioSource(poles)
WEATHER_MODE_ENV = "YOVAHTI_WEATHER_MODE"
clients: set[WebSocket] = set()
log = logging.getLogger(__name__)
last_live: tuple[Weather, datetime] | None = None  # the last valid FMI reading, kept through failures and mode changes
poller: asyncio.Task | None = None  # polls FMI while in live mode; None in fixed mode
last_forecast: list[ForecastStep] = []  # the last FMI forecast with any hours, kept through failures and mode changes
last_forecast_fetched_at: datetime | None = None  # real time of the fetch that gave last_forecast
forecast_poller: asyncio.Task | None = None  # fetches the forecast hourly while in live mode; None in fixed mode
last_warnings: Fetched[list[PedestrianWarning]] | None = None  # FMI's pedestrian warnings for Pirkanmaa
last_road: Fetched[RoadReading] | None = None  # the Rautaharkko road weather station
ice_pollers: list[asyncio.Task] = []  # read the ice sources while in live mode
notice_settings = Settings()
notices = NoticeBoard(notice_settings)  # the patrol notices' sent log, re-checked every tick
notice_forecast: ColdMapForecast | None = None  # the forecast the last re-check rested on


def fetch_fmi() -> str:
    """One blocking request to FMI. Tests swap this out; nothing else touches the network."""
    with urllib.request.urlopen(FMI_URL, timeout=15) as reply:
        return reply.read().decode("utf-8")


async def poll_fmi() -> None:
    """Ask FMI once and hand a valid reading to the engine. A failed request or no valid reading keeps the last one."""
    global last_live
    try:
        text = await asyncio.to_thread(fetch_fmi)
    except Exception as error:
        log.warning("FMI request failed, keeping the last reading: %s", error)
        return
    reading = parse_fmi(text)
    if reading is None:
        log.warning("FMI reply had no valid reading, keeping the last one")
        return
    if engine.weather_mode is not WeatherMode.LIVE:
        return  # switched to fixed while the request was in flight
    last_live = reading
    if engine.forecast_scenario is None:  # a running cold snap drives the weather instead (follow_cold_snap)
        engine.set_weather(reading[0], WeatherMode.LIVE, reading[1])


def fetch_fmi_forecast() -> str:
    """One blocking request for FMI's forecast. Tests swap this out; nothing else touches the network."""
    with urllib.request.urlopen(FMI_FORECAST_URL, timeout=15) as reply:
        return reply.read().decode("utf-8")


async def poll_fmi_forecast() -> None:
    """Ask FMI for its forecast once and keep it. A failed request or a forecast with no hours keeps the last one."""
    global last_forecast, last_forecast_fetched_at
    try:
        text = await asyncio.to_thread(fetch_fmi_forecast)
    except Exception as error:
        log.warning("FMI forecast request failed, keeping the last forecast: %s", error)
        return
    forecast = parse_fmi_forecast(text)
    if not forecast:
        log.warning("FMI forecast reply had no valid hours, keeping the last forecast")
        return
    last_forecast, last_forecast_fetched_at = forecast, clock.now()


def fetch_cap_feed() -> str:
    """One blocking request for FMI's warnings feed (a few MB). Tests swap this out."""
    with urllib.request.urlopen(CAP_FEED_URL, timeout=30) as reply:
        return reply.read().decode("utf-8")


def fetch_road_station() -> str:
    """One blocking request for the Rautaharkko road weather station. Tests swap this out."""
    request = urllib.request.Request(ROAD_STATION_URL, headers={"Digitraffic-User": DIGITRAFFIC_USER})
    with urllib.request.urlopen(request, timeout=15) as reply:
        return reply.read().decode("utf-8")


async def poll_cap_feed() -> None:
    """Read FMI's pedestrian warnings once. A failed request or an unreadable feed keeps the last reading."""
    global last_warnings
    try:
        warnings = parse_cap_feed(await asyncio.to_thread(fetch_cap_feed))
    except Exception as error:
        log.warning("FMI warnings request failed, keeping the last reading: %s", error)
        return
    if warnings is None:
        log.warning("FMI warnings feed was not readable, keeping the last reading")
        return
    last_warnings = Fetched(warnings, clock.now())


async def poll_road_station() -> None:
    """Read the road weather station once. A failed request or no surface temperature keeps the last reading."""
    global last_road
    try:
        reading = parse_road_station(await asyncio.to_thread(fetch_road_station))
    except Exception as error:
        log.warning("Road weather request failed, keeping the last reading: %s", error)
        return
    if reading is None:
        log.warning("Road weather reply had no surface temperature, keeping the last reading")
        return
    last_road = Fetched(reading, clock.now())


async def poll_now_and_every(poll: Callable[[], Awaitable[None]], every_s: Callable[[], float]) -> None:
    """Poll now, then every `every_s()` seconds; a failure is logged and polling goes on."""
    while True:
        try:
            await poll()
        except Exception:
            log.exception("Poll failed; polling goes on")
        await asyncio.sleep(every_s())


async def poll_fmi_forever() -> None:
    while True:
        await asyncio.sleep(POLL_S)
        try:
            await poll_fmi()
        except Exception:
            log.exception("FMI poll failed; polling goes on")


async def poll_fmi_forecast_forever() -> None:
    while True:
        await asyncio.sleep(FORECAST_POLL_S)
        try:
            await poll_fmi_forecast()
        except Exception:
            log.exception("FMI forecast poll failed; polling goes on")


def stop_polling() -> None:
    global poller, forecast_poller
    for task in ice_pollers:
        task.cancel()
    ice_pollers.clear()
    if poller is not None:
        poller.cancel()
        poller = None
    if forecast_poller is not None:
        forecast_poller.cancel()
        forecast_poller = None


async def go_live() -> None:
    """Switch to live weather: fetch now, then every POLL_S. Until a first valid reading the weather stays as it was.

    The forecast is fetched now too, then every FORECAST_POLL_S.
    """
    stop_polling()
    if last_live is not None:
        engine.set_weather(last_live[0], WeatherMode.LIVE, last_live[1])
    else:
        engine.set_weather(engine.weather, WeatherMode.LIVE, None)
    await poll_fmi()
    await poll_fmi_forecast()
    global poller, forecast_poller
    poller = asyncio.create_task(poll_fmi_forever())
    forecast_poller = asyncio.create_task(poll_fmi_forecast_forever())
    # The ice sources start in the background: the warnings feed is large and needn't hold up the switch
    ice_pollers.append(asyncio.create_task(poll_now_and_every(poll_cap_feed, lambda: CAP_POLL_S)))
    ice_pollers.append(asyncio.create_task(poll_now_and_every(poll_road_station, lambda: ROAD_POLL_S)))


def go_fixed(weather: Weather) -> None:
    stop_polling()
    engine.set_weather(weather)


async def apply_startup_weather() -> None:
    """Put the engine on the weather the server starts with: the mode from the environment, default fixed."""
    raw = os.environ.get(WEATHER_MODE_ENV, WeatherMode.FIXED)
    try:
        mode = WeatherMode(raw)
    except ValueError:
        raise ValueError(f"{WEATHER_MODE_ENV} must be one of {[m.value for m in WeatherMode]}, got {raw!r}") from None
    if mode is WeatherMode.LIVE:
        await go_live()
    else:
        go_fixed(FIXED_WEATHER)


def follow_cold_snap(now: datetime) -> None:
    """While the cold snap runs, its weather at `now` is the Ambient Weather, so the header, the live Cold Map and
    the Freeze-Risk Scores all see it. The weather mode stays as it was; there is no observation time."""
    weather = engine.cold_snap_weather(now)
    if weather is not None and (weather != engine.weather or engine.weather_observed_at is not None):
        engine.set_weather(weather, engine.weather_mode, None)


def recheck_notices(now: datetime, state: LiveState) -> None:
    """Work the notice plan out again from the latest forecast and send what is due, then the live alerts."""
    global notice_forecast
    steps, fetched_at, scenario = _current_forecast()
    forecast, source, planned = None, None, []
    if steps:
        forecast = engine.cold_map_forecast(steps, now, PLAN_HOURS, fetched_at, scenario)
        ice = engine.ice_banner(now, last_warnings, last_road, steps, fetched_at, scenario)
        shift = steps[0].time if scenario else shift_start(now, notice_settings)
        source = f"scenario from {steps[0].time.isoformat()}" if scenario else "FMI"
        planned = plan(forecast, ice, now, shift, notice_settings, scenario)
    notice_forecast = forecast
    notices.update(now, planned, source)
    facts = {i.track_id: TrackFacts(*engine.track_facts(i.track_id)) for i in state.active_incidents}
    notices.observe(now, state.active_incidents, facts)


def _drop_track(track_id: str) -> None:
    """Remove a Track from the engine immediately (e.g. walker arrived inside Warm Place or police picked up)."""
    engine.tracks.pop(track_id, None)
    engine._sensor_ids = {k: v for k, v in engine._sensor_ids.items() if v != track_id}


def _sync_interactive_routes() -> None:
    """Feed active Guided Route waypoints to interactive guided walkers without resetting their progress."""
    if not scenarios.interactive or engine.planner is None:
        return
    pole_xy = {p.pole_id: (p.e, p.n) for p in poles}
    routes: list[tuple[str, float, float, str, tuple[float, float], list[tuple[float, float]]]] = []
    for trk in engine.tracks.values():
        if trk.route is not None:
            dest_en = (trk.route.place.e, trk.route.place.n)
            pts = [pole_xy[pid] for pid in trk.route.pole_ids if pid in pole_xy]
            pts.append(dest_en)
            routes.append((trk.track_id, trk.e, trk.n, trk.route.place.name, dest_en, pts))
    scenarios.sync_routes(routes)


def tick() -> str:
    now = clock.now()
    follow_cold_snap(now)
    for t, event in scenarios.events_until(now):
        engine.ingest(event, t)
    # Remove any interactive guided walker who just stepped inside their Warm Place!
    arrived_ids, arrived_pos = scenarios.pop_arrived()
    for tid in arrived_ids:
        _drop_track(tid)
    for ae, an in arrived_pos:
        for tid, trk in list(engine.tracks.items()):
            if ((trk.e - ae) ** 2 + (trk.n - an) ** 2) ** 0.5 <= 12.0 and trk.posture is Posture.WALKING:
                _drop_track(tid)
    state = engine.step(now)
    _sync_interactive_routes()
    recheck_notices(now, state)
    state.notices_version = notices.version
    return state.model_dump_json()


async def broadcast_forever() -> None:
    while True:
        message = tick()
        for ws in list(clients):
            try:
                await ws.send_text(message)
            except Exception:
                clients.discard(ws)
        await asyncio.sleep(TICK_WALL_S)


@contextlib.asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    await apply_startup_weather()
    scenarios.layout = load_layout(LAYOUT_FILE, poles)
    engine.set_stalls(scenarios.layout.stalls)
    task = asyncio.create_task(broadcast_forever())
    yield
    task.cancel()
    stop_polling()


app = FastAPI(title="Yövahti", lifespan=lifespan)


@app.post("/api/sensor/event", status_code=202)
async def sensor_event(event: SensorEvent) -> dict[str, int]:
    engine.ingest(event, clock.now())
    return {"accepted": len(event.detections)}


@app.post("/api/operator/action", status_code=202)
async def operator_action(action: OperatorAction) -> dict[str, str]:
    if not engine.operator_action(action):
        raise HTTPException(404, f"No active Track {action.track_id}")
    return {"track_id": action.track_id, "decision": action.decision}


@app.get("/api/demo/scenarios")
async def demo_scenarios() -> list[str]:
    return [s.value for s in ScenarioName]


@app.post("/api/demo/scenario", status_code=202)
async def demo_scenario(req: DemoScenario) -> dict[str, list[str]]:
    return {"actor_ids": scenarios.start(req.name, clock.now())}


@app.post("/api/demo/speed")
async def demo_speed(req: DemoSpeed) -> dict[str, float]:
    clock.set_speed(req.speed)
    return {"speed": clock.speed}


class DemoTimeRequest(BaseModel):
    hour: float  # 0..24 local Helsinki hour, e.g. 2.5 for 02:30


class DemoSpawnRequest(BaseModel):
    lon: float
    lat: float
    mode: Literal["guided", "collapsed"] = "guided"


class DemoCollapseRequest(BaseModel):
    track_id: str


def _helsinki_tz():
    try:
        return ZoneInfo("Europe/Helsinki")
    except ZoneInfoNotFoundError:
        return timezone(timedelta(hours=2))


@app.post("/api/demo/time")
async def demo_time(req: DemoTimeRequest) -> dict[str, str]:
    """Set the simulated Helsinki time-of-day so Warm Places open/close and Guided Routes re-plan live."""
    tz = _helsinki_tz()
    old_now = clock.now()
    local_now = old_now.astimezone(tz)
    h = int(req.hour) % 24
    m = int(round((req.hour % 1) * 60)) % 60
    target_local = local_now.replace(hour=h, minute=m, second=0, microsecond=0)
    target_utc = target_local.astimezone(UTC)
    delta = target_utc - old_now
    clock.set_time(target_utc)
    scenarios.shift_time(delta)
    if engine._last_step is not None:
        engine._last_step += delta
    for trk in engine.tracks.values():
        trk.last_seen += delta
        if trk.spell is not None:
            trk.spell.started += delta
            if trk.spell.check_in_at is not None:
                trk.spell.check_in_at += delta
            if trk.spell.next_check_in is not None:
                trk.spell.next_check_in += delta
            if trk.spell.moving_since is not None:
                trk.spell.moving_since += delta
            if trk.spell.active_since is not None:
                trk.spell.active_since += delta
            if trk.spell.alert_at is not None:
                trk.spell.alert_at += delta
        for idx, (pt_t, pe, pn) in enumerate(trk.path):
            trk.path[idx] = (pt_t + delta, pe, pn)
    return {"timestamp": target_utc.isoformat()}


@app.post("/api/demo/spawn", status_code=202)
async def demo_spawn(req: DemoSpawnRequest) -> dict[str, str]:
    """Spawn an interactive person directly at a clicked spot on Keskustori."""
    now = clock.now()
    actor_id = scenarios.spawn_interactive(req.lon, req.lat, req.mode, now)
    actor = scenarios.interactive[actor_id]
    for ev in scenarios._events_at(now):
        engine.ingest(ev, now)
    for trk in engine.tracks.values():
        if trk.last_seen == now and ((trk.e - actor.e) ** 2 + (trk.n - actor.n) ** 2) ** 0.5 <= 5.0:
            actor.track_id = trk.track_id
            if req.mode == "collapsed":
                trk.posture = Posture.LYING
                trk.motion_level = 0.02
                trk.concern = Concern.IMMOBILE
                trk.last_concern = Concern.IMMOBILE
                trk.stage = Stage.PATROL_ALERT
                spell = StillSpell.begin(now - timedelta(minutes=6), Posture.LYING)
                spell.check_in_at = now - timedelta(minutes=4)
                spell.alert_at = now
                spell.score = 100.0
                trk.spell = spell
            else:
                trk.concern = Concern.WANDERING
                trk.last_concern = Concern.WANDERING
                trk.score = 48.0
                trk.score_stage = Stage.CHECK_IN
                trk.stage = Stage.CHECK_IN
                trk.route = engine._guide(trk, now)
    _sync_interactive_routes()
    return {"actor_id": actor_id}


@app.post("/api/demo/collapse-track", status_code=202)
async def demo_collapse_track(req: DemoCollapseRequest) -> dict[str, str]:
    """Turn an active Track into a collapsed/immobile emergency right where they stand."""
    trk = engine.tracks.get(req.track_id)
    if trk is None:
        raise HTTPException(404, f"No active Track {req.track_id}")
    now = clock.now()
    scenarios.collapse_near(trk.lon, trk.lat, track_id=req.track_id)
    trk.posture = Posture.LYING
    trk.motion_level = 0.02
    trk.concern = Concern.IMMOBILE
    trk.last_concern = Concern.IMMOBILE
    trk.stage = Stage.PATROL_ALERT
    trk.route = None
    spell = StillSpell.begin(now - timedelta(minutes=6), Posture.LYING)
    spell.check_in_at = now - timedelta(minutes=4)
    spell.alert_at = now
    spell.score = 100.0
    trk.spell = spell
    return {"track_id": req.track_id, "status": "collapsed"}


@app.post("/api/demo/clear-track", status_code=202)
async def demo_clear_track(req: DemoCollapseRequest) -> dict[str, str]:
    """Police/patrol have taken the person to safety: remove the Track and extinguish the locked pole beacon."""
    trk = engine.tracks.get(req.track_id)
    if trk is None:
        raise HTTPException(404, f"No active Track {req.track_id}")
    scenarios.remove_near(trk.lon, trk.lat, track_id=req.track_id)
    _drop_track(req.track_id)
    return {"track_id": req.track_id, "status": "cleared"}


@app.post("/api/demo/reset")
async def demo_reset() -> dict[str, float]:
    scenarios.reset()
    engine.reset()
    notices.reset()
    clock.set_speed(1.0)
    await apply_startup_weather()
    return {"speed": clock.speed}


@app.post("/api/demo/cold-snap", status_code=202)
async def demo_cold_snap() -> dict[str, str]:
    """Run the scripted cold snap from now in place of FMI's forecast and the Ambient Weather, on the demo clock,
    until reset or a change of weather mode."""
    now = clock.now()
    engine.start_cold_snap(now)
    follow_cold_snap(now)
    return {"starts_at": now.isoformat()}


@app.post("/api/demo/weather")
async def demo_weather(req: DemoWeather) -> dict[str, float | str]:
    """Switch the Ambient Weather. A running cold snap ends: the presenter chose other weather."""
    given = {k: v for k, v in req.model_dump(exclude_none=True).items() if k != "mode"}
    if req.mode is WeatherMode.LIVE and given:
        raise HTTPException(422, "Live weather comes from FMI; give no values with mode live")
    engine.end_cold_snap()
    if req.mode is WeatherMode.LIVE:
        await go_live()
    else:
        go_fixed(replace(FIXED_WEATHER, **given))
    weather = engine.weather
    return {
        "mode": req.mode,
        "temp_c": weather.temp_c,
        "wind_ms": weather.wind_ms,
        "wind_dir_deg": weather.wind_dir_deg,
    }


@app.get("/api/poles")
async def get_poles() -> dict:
    """The Poles as GeoJSON, for the map."""
    return json.loads(POLES_FILE.read_text(encoding="utf-8"))


@app.get("/api/warm-places")
async def get_warm_places() -> dict:
    """The Warm Places as GeoJSON, for the map."""
    return json.loads(WARM_PLACES_FILE.read_text(encoding="utf-8"))


NO_FORECAST = "No forecast: it comes from FMI in live weather mode, and none has been fetched yet"


def _current_forecast() -> tuple[list[ForecastStep], datetime | None, bool]:
    """The forecast hours, when they were fetched and whether they are the demo scenario; no hours if none."""
    if engine.forecast_scenario is not None:
        return engine.forecast_scenario, engine.forecast_scenario[0].time, True
    if engine.weather_mode is WeatherMode.LIVE and last_forecast:
        return last_forecast, last_forecast_fetched_at, False
    return [], None, False


def _forecast_steps() -> list[ForecastStep]:
    """The forecast to answer with; 404 without a scenario in fixed weather mode, or before the first one arrives."""
    steps, _, _ = _current_forecast()
    if not steps:
        raise HTTPException(404, NO_FORECAST)
    return steps


@app.get("/api/cold-map")
async def get_cold_map(at: datetime | None = None) -> ColdMapGrid:
    """The Cold Map as a grid, for the viewer's overlay. Reload it only when `version` changes.

    With `at`, the Cold Map for the forecast hour within half an hour of that time instead.
    """
    if at is not None:
        if at.tzinfo is None:
            raise HTTPException(422, "Give `at` with a time zone, for example 2026-12-16T18:00:00Z")
        _, _, scenario = _current_forecast()
        grid = engine.forecast_cold_map_grid(_forecast_steps(), clock.now(), at, scenario)
        if grid is None:
            raise HTTPException(404, f"No forecast hour within half an hour of {at.isoformat()}")
        return grid
    grid = engine.cold_map_grid()
    if grid is None:
        raise HTTPException(404, "There is no Cold Map without Poles")
    return grid


@app.get("/api/cold-map/forecast")
async def get_cold_map_forecast(hours: int = Query(DEFAULT_HOURS, ge=1, le=MAX_HOURS)) -> ColdMapForecast:
    """When the square turns dangerous in the coming hours, square-wide and per zone."""
    steps = _forecast_steps()
    _, fetched_at, scenario = _current_forecast()
    return engine.cold_map_forecast(steps, clock.now(), hours, fetched_at, scenario)


@app.get("/api/ice")
async def get_ice() -> IceBanner:
    """The ice banner at its level (local, regional or none), from FMI's warnings, the road station and our rule."""
    steps, fetched_at, scenario = _current_forecast()
    return engine.ice_banner(clock.now(), last_warnings, last_road, steps, fetched_at, scenario)


@app.get("/api/notices")
async def get_notices() -> PatrolNotices:
    """The patrol notices sent to the planner, newest first, and the next ones planned."""
    now = notices.computed_at or clock.now()
    f = notice_forecast
    s = notice_settings
    scenario = bool(f and f.scenario)
    return PatrolNotices(
        computed_at=now,
        forecast_source=f.source if f else None,
        scenario=scenario,
        shift_start=(f.hours[0].time if scenario and f.hours else shift_start(now, s)) if f else None,
        sent=list(reversed(notices.sent)),
        planned=notices.planned(now),
        assumptions=NoticeAssumptions(
            confirmed=False,
            shift_start_local=f"{s.shift_start_local:%H:%M}",
            shift_hours=s.shift_hours,
            shift_starts_at_scenario_start=scenario,
            heads_up_lead_min=s.heads_up_lead.total_seconds() / 60,
            market_closes_local=f"{s.market_closes_local:%H:%M}",
            quiet_until_local=f"{s.quiet_until_local:%H:%M}",
            patrol_response_min=f.assumptions.patrol_response_min if f else None,
        ),
    )


@app.get("/api/layout")
async def get_layout() -> SiteLayout:
    return scenarios.layout


@app.put("/api/layout")
async def put_layout(layout: SiteLayout) -> SiteLayout:
    """Replace the whole layout."""
    try:
        check_layout(layout, poles)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    save_layout(layout, LAYOUT_FILE)
    scenarios.layout = layout
    engine.set_stalls(layout.stalls)
    return layout


@app.websocket("/ws/live")
async def live(ws: WebSocket) -> None:
    await ws.accept()
    clients.add(ws)
    try:
        while True:
            await ws.receive_text()  # we don't expect messages; this just notices disconnects
    except WebSocketDisconnect:
        clients.discard(ws)
