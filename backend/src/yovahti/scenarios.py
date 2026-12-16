"""Scripted people for the demo and tests: a Detection source that plays scenarios on the engine clock.

Each scenario is a path through the square in EPSG:3067. A body is reported by the nearest placed
Sensor Unit that can see it, under a unit-specific sensor_track_id, like real Sensor Units would.
While no Sensor Units are placed, every Pole counts as one that sees all around it.
"""

import math
import random
import secrets
from collections.abc import Callable
from dataclasses import dataclass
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


class ScenarioSource:
    def __init__(self, poles: list[Pole], sensor_range_m: float = 25.0, cadence_s: float = 1.0) -> None:
        self.poles = poles
        self.layout = SiteLayout()
        self.sensor_range_m = sensor_range_m
        self.cadence = timedelta(seconds=cadence_s)
        self.actors: dict[str, Actor] = {}
        self._cursor: datetime | None = None

    def start(self, name: ScenarioName, now: datetime) -> list[str]:
        """Add the scenario's people, all starting now; returns their actor IDs."""
        ids = []
        for script in SCRIPTS[name]:
            actor_id = f"{name.value}_{secrets.token_hex(2)}"
            self.actors[actor_id] = Actor(actor_id, script, now, random.Random(actor_id))
            ids.append(actor_id)
        return ids

    def reset(self) -> None:
        self.actors.clear()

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
