"""Scripted people for the demo and tests: a Detection source that plays scenarios on the engine clock.

Each scenario is a path through the square in EPSG:3067. A body is reported by the nearest placed
Sensor Unit that can see it, under a unit-specific sensor_track_id, like real Sensor Units would.
While no Sensor Units are placed, every Pole counts as one that sees all around it.
"""

import math
import random
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from pyproj import Transformer
from pyproj.enums import TransformDirection

from yovahti.contracts import Detection, Posture, ScenarioName, SensorEvent, SensorUnit, SiteLayout
from yovahti.poles import Pole, nearest_pole

_to_wgs = Transformer.from_crs(3067, 4326, always_xy=True)

# elapsed seconds -> (e, n, posture, motion_level, breathing_bpm), or None once the person has left
Script = Callable[[float], tuple[float, float, Posture, float, float] | None]


def _walk(a: tuple[float, float], b: tuple[float, float], speed: float, t: float) -> tuple[float, float, bool]:
    """Position walking from a to b at `speed` m/s after t seconds, and whether b was reached."""
    d = math.hypot(b[0] - a[0], b[1] - a[1])
    f = min(t * speed / d, 1.0)
    return a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, f >= 1.0


def collapse(t: float):
    e, n, arrived = _walk((327556, 6822600), (327588, 6822566), 1.2, t)
    return (e, n, Posture.LYING, 0.03, 10.0) if arrived else (e, n, Posture.WALKING, 0.6, 16.0)


def lost_wanderer(t: float):
    # 6 m circles, slowly drifting east across three Poles' coverage
    return (327578 + 6 * math.cos(t / 6) + 0.03 * t, 6822548 + 6 * math.sin(t / 6), Posture.WALKING, 0.5, 18.0)


def tram_stop_sitter(t: float):
    # Waiting for the night tram on Hämeenkatu by the sauna, and nodding off. After a few seconds of shifting
    # about they sit still and get a Check-in after about 5 min (sitting times are three times lying's). At 6:00
    # they stir for 30 s, which answers it, then go still again: the stir resets nothing, and the Patrol Alert
    # comes at the sitting cap, about 16 min after they sat still. They sit just behind the tram shelter, on
    # the market side (the Cold Map gives about -20.5 °C wind chill in the default demo weather)
    still = t >= 6 and not 6 * 60 <= t < 6 * 60 + 30
    return (327595, 6822523, Posture.SITTING, 0.05 if still else 0.4, 11.0 if still else 15.0)


def passer_by(t: float):
    e, n, arrived = _walk((327550, 6822590), (327640, 6822530), 1.4, t)
    return None if arrived else (e, n, Posture.WALKING, 0.6, 16.0)


def _sitter(e: float, n: float) -> Script:
    """Sits down at (e, n), shifts about for a few seconds, then stays still."""

    def script(t: float):
        return (e, n, Posture.SITTING, 0.05, 11.0) if t >= 6 else (e, n, Posture.SITTING, 0.4, 15.0)

    return script


# Shelter contrast: two people sit down at the same moment. Spots picked from the Cold Map under the
# default fixed Ambient Weather (from 200°) with the market's stalls in place:
# - open ground north of the stalls, 5 m from POLE_11: full Ambient wind, about -25.1 °C wind chill
# - against the lee side of a stall, 7 m from POLE_21: about -20.4 °C
# The alarm times slide with the wind chill, so the exposed one gets the Check-in and the Patrol Alert about
# 45 s sooner. Both are in one alarm band, so with alarm.SLIDING_TIMES off they would get them together.
exposed_sitter = _sitter(327617.5, 6822665.5)
sheltered_sitter = _sitter(327611.5, 6822561.5)


SCRIPTS: dict[ScenarioName, tuple[Script, ...]] = {
    ScenarioName.COLLAPSE: (collapse,),
    ScenarioName.LOST_WANDERER: (lost_wanderer,),
    ScenarioName.TRAM_STOP_SITTER: (tram_stop_sitter,),
    ScenarioName.PASSER_BY: (passer_by,),
    ScenarioName.SHELTER_CONTRAST: (exposed_sitter, sheltered_sitter),
}


def unit_distance(unit: SensorUnit, lon: float, lat: float) -> float | None:
    """Horizontal metres from the Sensor Unit to a body, or None if the body is out of its range or view.
    Worked out from lon/lat because headings count from true north, which is 2.8° off grid north here."""
    m_per_deg = 111_320
    east = (lon - unit.lon) * m_per_deg * math.cos(math.radians(unit.lat))
    north = (lat - unit.lat) * m_per_deg
    d = math.hypot(east, north)
    off_axis = (math.degrees(math.atan2(east, north)) - unit.heading_deg + 180) % 360 - 180
    return d if d <= unit.range_m and abs(off_axis) <= unit.fov_deg / 2 else None


@dataclass
class Actor:
    actor_id: str
    script: Script
    start: datetime
    rng: random.Random


@dataclass
class InteractiveActor:
    """A person spawned directly on the square who either follows the lit Guided Route or collapses in place."""

    actor_id: str
    e: float
    n: float
    mode: str  # "guided" or "collapsed"
    start: datetime
    rng: random.Random
    waypoints: list[tuple[float, float]] = field(default_factory=list)
    dest_name: str | None = None
    dest_en: tuple[float, float] | None = None
    track_id: str | None = None
    arrived: bool = False
    _last_t: datetime | None = None
    _circle_phase: float = 0.0


def _trim_passed_waypoints(pos: tuple[float, float], pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Drop leading waypoints the walker is already at or past so they never turn backwards."""
    out = list(pts)
    while len(out) >= 2:
        p0, p1 = out[0], out[1]
        d0 = math.hypot(p0[0] - pos[0], p0[1] - pos[1])
        if d0 <= 6.0:
            out.pop(0)
            continue
        seg_x, seg_y = p1[0] - p0[0], p1[1] - p0[1]
        seg_len2 = seg_x * seg_x + seg_y * seg_y
        if seg_len2 > 1e-6:
            proj = ((pos[0] - p0[0]) * seg_x + (pos[1] - p0[1]) * seg_y) / seg_len2
            if proj > 0.15:
                out.pop(0)
                continue
        break
    return out


class ScenarioSource:
    def __init__(self, poles: list[Pole], sensor_range_m: float = 25.0, cadence_s: float = 1.0) -> None:
        self.poles = poles
        self.layout = SiteLayout()
        self.sensor_range_m = sensor_range_m
        self.cadence = timedelta(seconds=cadence_s)
        self.actors: dict[str, Actor] = {}
        self.interactive: dict[str, InteractiveActor] = {}
        self.arrived_track_ids: list[str] = []
        self.arrived_positions: list[tuple[float, float]] = []
        self._cursor: datetime | None = None

    def start(self, name: ScenarioName, now: datetime) -> list[str]:
        """Add the scenario's people, all starting now; returns their actor IDs."""
        ids = []
        for script in SCRIPTS[name]:
            actor_id = f"{name.value}_{secrets.token_hex(2)}"
            self.actors[actor_id] = Actor(actor_id, script, now, random.Random(actor_id))
            ids.append(actor_id)
        return ids

    def spawn_interactive(self, lon: float, lat: float, mode: str, now: datetime) -> str:
        """Spawn an interactive person at (lon, lat) who either follows Guided Routes or lies collapsed."""
        e, n = _to_wgs.transform(lon, lat, direction=TransformDirection.INVERSE)
        actor_id = f"live_{secrets.token_hex(2)}"
        self.interactive[actor_id] = InteractiveActor(
            actor_id=actor_id,
            e=e,
            n=n,
            mode=mode,
            start=now,
            rng=random.Random(actor_id),
            _last_t=now,
        )
        return actor_id

    def collapse_near(self, lon: float, lat: float, track_id: str | None = None) -> bool:
        """Turn the matching or nearest interactive walker into a collapsed person right where they stand."""
        if not self.interactive:
            return False
        if track_id:
            for actor in self.interactive.values():
                if actor.track_id == track_id:
                    actor.mode = "collapsed"
                    actor.waypoints.clear()
                    actor.dest_name = None
                    actor.dest_en = None
                    return True
        e, n = _to_wgs.transform(lon, lat, direction=TransformDirection.INVERSE)
        nearest = min(self.interactive.values(), key=lambda a: math.hypot(a.e - e, a.n - n))
        nearest.mode = "collapsed"
        nearest.waypoints.clear()
        nearest.dest_name = None
        nearest.dest_en = None
        return True

    def remove_near(self, lon: float, lat: float, track_id: str | None = None) -> bool:
        """Remove an interactive or scripted actor after police/patrol pickup."""
        removed = False
        if track_id:
            for aid, actor in list(self.interactive.items()):
                if actor.track_id == track_id:
                    del self.interactive[aid]
                    removed = True
        e, n = _to_wgs.transform(lon, lat, direction=TransformDirection.INVERSE)
        if not removed and self.interactive:
            nearest = min(self.interactive.values(), key=lambda a: math.hypot(a.e - e, a.n - n))
            if math.hypot(nearest.e - e, nearest.n - n) <= 15.0:
                del self.interactive[nearest.actor_id]
                removed = True
        if not removed and self.actors and self._cursor is not None:
            for aid, sactor in list(self.actors.items()):
                elapsed = (self._cursor - sactor.start).total_seconds()
                if elapsed < 0:
                    continue
                reading = sactor.script(elapsed)
                if reading is not None and math.hypot(reading[0] - e, reading[1] - n) <= 15.0:
                    del self.actors[aid]
                    removed = True
                    break
        return removed

    def sync_routes(
        self,
        routes: list[tuple[str, float, float, str, tuple[float, float], list[tuple[float, float]]]],
    ) -> None:
        """Hand active Guided Route waypoints (EPSG:3067) to interactive guided walkers without resetting progress."""
        for actor in self.interactive.values():
            if actor.mode != "guided":
                continue
            matched: tuple[str, float, float, str, tuple[float, float], list[tuple[float, float]]] | None = None
            if actor.track_id is not None:
                for entry in routes:
                    if entry[0] == actor.track_id:
                        matched = entry
                        break
            if matched is None:
                best_d = 22.0
                for entry in routes:
                    d = math.hypot(actor.e - entry[1], actor.n - entry[2])
                    if d < best_d:
                        best_d = d
                        matched = entry
            if matched is None:
                continue
            tid, _te, _tn, place_name, dest_en, pts = matched
            actor.track_id = tid
            # Only rebuild waypoints on first assignment or when the destination Warm Place changes (e.g. time scrub).
            if actor.dest_name != place_name or not actor.waypoints:
                actor.dest_name = place_name
                actor.dest_en = dest_en
                actor.waypoints = _trim_passed_waypoints((actor.e, actor.n), pts)

    def pop_arrived(self) -> tuple[list[str], list[tuple[float, float]]]:
        """Return and clear track IDs and positions of guided walkers who reached their Warm Place."""
        ids = list(self.arrived_track_ids)
        pos = list(self.arrived_positions)
        self.arrived_track_ids.clear()
        self.arrived_positions.clear()
        return ids, pos

    def shift_time(self, delta: timedelta) -> None:
        """Keep active scenarios and interactive walkers aligned when the demo Time-of-Day ruler jumps."""
        if self._cursor is not None:
            self._cursor += delta
        for actor in self.actors.values():
            actor.start += delta
        for actor in self.interactive.values():
            actor.start += delta
            if actor._last_t is not None:
                actor._last_t += delta

    def reset(self) -> None:
        self.actors.clear()
        self.interactive.clear()
        self.arrived_track_ids.clear()
        self.arrived_positions.clear()

    def events_until(self, now: datetime) -> list[tuple[datetime, SensorEvent]]:
        """Sensor events at a steady cadence from the last call up to `now`, so a sped-up clock
        doesn't make people jump between readings."""
        if self._cursor is None or now - self._cursor > timedelta(hours=1):
            self._cursor = now - self.cadence
        out = []
        while self._cursor + self.cadence <= now:
            self._cursor += self.cadence
            out.extend((self._cursor, ev) for ev in self._events_at(self._cursor))
        return out

    def _events_at(self, t: datetime) -> list[SensorEvent]:
        by_sensor: dict[tuple[str, str], list[Detection]] = {}
        for actor in list(self.actors.values()):
            elapsed = (t - actor.start).total_seconds()
            if elapsed < 0:
                continue
            reading = actor.script(elapsed)
            if reading is None:
                del self.actors[actor.actor_id]
                continue
            e, n, posture, motion, bpm = reading
            e, n = e + actor.rng.gauss(0, 0.15), n + actor.rng.gauss(0, 0.15)
            lon, lat = _to_wgs.transform(e, n)
            sensor = self._seen_by(e, n, lon, lat)
            if sensor is None:  # blind spot: nobody sees them
                continue
            by_sensor.setdefault(sensor, []).append(
                Detection(
                    sensor_track_id=f"{sensor[1]}:{actor.actor_id[-4:]}",
                    lon=lon,
                    lat=lat,
                    posture=posture,
                    motion_level=min(max(motion + actor.rng.gauss(0, 0.02), 0.0), 1.0),
                    breathing_bpm=bpm,
                )
            )
        # Interactive spawned people (guided walkers & collapsed people)
        for actor in list(self.interactive.values()):
            dt = 1.0 if actor._last_t is None else max(0.0, min(5.0, (t - actor._last_t).total_seconds()))
            actor._last_t = t
            if actor.mode == "collapsed":
                posture, motion, bpm = Posture.LYING, 0.02, 10.0
            else:
                posture, motion, bpm = Posture.WALKING, 0.55, 17.0
                if actor.waypoints:
                    # Walk cleanly pole-to-pole toward the open Warm Place without ever getting reset backwards
                    step = 1.65 * dt
                    while step > 0 and actor.waypoints:
                        wx, wy = actor.waypoints[0]
                        d = math.hypot(wx - actor.e, wy - actor.n)
                        if d <= max(step, 2.0):
                            actor.e, actor.n = wx, wy
                            step = max(0.0, step - d)
                            actor.waypoints.pop(0)
                        else:
                            actor.e += (wx - actor.e) / d * step
                            actor.n += (wy - actor.n) / d * step
                            step = 0.0
                elif actor.dest_en is not None:
                    # Walk the final metres straight into the Warm Place entrance
                    dx, dy = actor.dest_en[0] - actor.e, actor.dest_en[1] - actor.n
                    d = math.hypot(dx, dy)
                    step = 1.65 * dt
                    if d <= max(step, 4.5):
                        actor.e, actor.n = actor.dest_en
                    else:
                        actor.e += dx / d * step
                        actor.n += dy / d * step
                else:
                    # Brief disoriented loop only before a Guided Route is assigned
                    actor._circle_phase += 0.38 * dt
                    actor.e += math.cos(actor._circle_phase) * 1.35 * dt
                    actor.n += math.sin(actor._circle_phase) * 1.35 * dt

                # Arrived at the Warm Place door: step inside and disappear cleanly!
                if (
                    actor.dest_en is not None
                    and math.hypot(actor.dest_en[0] - actor.e, actor.dest_en[1] - actor.n) <= 4.5
                ):
                    actor.arrived = True
                    if actor.track_id:
                        self.arrived_track_ids.append(actor.track_id)
                    self.arrived_positions.append((actor.e, actor.n))
                    del self.interactive[actor.actor_id]
                    continue

            e = actor.e + actor.rng.gauss(0, 0.08)
            n = actor.n + actor.rng.gauss(0, 0.08)
            lon, lat = _to_wgs.transform(e, n)
            sensor = self._seen_by(e, n, lon, lat)
            if sensor is None:
                # Keep continuous tracking for interactive demo actors across wide pole gaps & the final leg to the door
                pole = nearest_pole(self.poles, e, n)
                if pole is None:
                    continue
                sensor = (pole.pole_id, pole.pole_id)
            by_sensor.setdefault(sensor, []).append(
                Detection(
                    sensor_track_id=f"{sensor[1]}:{actor.actor_id[-4:]}",
                    lon=lon,
                    lat=lat,
                    posture=posture,
                    motion_level=min(max(motion + actor.rng.gauss(0, 0.02), 0.0), 1.0),
                    breathing_bpm=bpm,
                )
            )
        return [
            SensorEvent(pole_id=pid, timestamp=t, source="simulator", detections=dets)
            for (pid, _), dets in by_sensor.items()
        ]

    def _seen_by(self, e: float, n: float, lon: float, lat: float) -> tuple[str, str] | None:
        """(pole_id, ID of the Sensor Unit) of the nearest one that sees a body here."""
        if not self.layout.sensor_units:
            pole = nearest_pole(self.poles, e, n, self.sensor_range_m)
            return (pole.pole_id, pole.pole_id) if pole else None
        seen = [(d, u) for u in self.layout.sensor_units if (d := unit_distance(u, lon, lat)) is not None]
        if not seen:
            return None
        unit = min(seen, key=lambda s: s[0])[1]
        if any(p.pole_id == unit.mount_id for p in self.poles):
            return unit.mount_id, unit.unit_id
        # On a stall: SensorEvent needs a Pole, so report through the nearest one
        pole = nearest_pole(self.poles, *_to_wgs.transform(unit.lon, unit.lat, direction=TransformDirection.INVERSE))
        return (pole.pole_id, unit.unit_id) if pole else None
