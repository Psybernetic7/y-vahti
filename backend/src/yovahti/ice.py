"""The ice banner: whether the square's paving may be icy, at two levels, from three sources.

Local (the amber banner): our own rule on the forecast (a wet spell, then the air falling through +1 °C), or real
ice at the Digitraffic road weather station at Rautaharkko, 2.4 km away (an ice amount, a station warning that
means ice or frost, or clearly low friction).
Regional (a quiet notice): FMI's pedestrian weather warning for Pirkanmaa, which covers the whole region for a day
or more, or the road station only wet at or below 0 °C, which on a salted road is no sign of ice by itself.
The road station can only raise a level, never clear one. Each level holds for HOLD after its last reason ends.
Parsing and the rule are pure; `now` comes from the caller (ADR 0001).
"""

import json
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timedelta

from yovahti.contracts import IceBanner, IceLevel, IceReason, IceSource, IceSourceState
from yovahti.warm_places import helsinki

CAP_FEED_URL = "https://alerts.fmi.fi/cap/feed/atom_en-GB.xml"
CAP_POLL_S = 1800  # the feed is a few MB; FMI updates warnings a few times a day
ROAD_STATION_URL = "https://tie.digitraffic.fi/api/weather/v1/stations/4064/data"  # Tampere Rautaharkko
ROAD_POLL_S = 600
DIGITRAFFIC_USER = "hackathon-demo"  # Digitraffic asks clients to name themselves in a Digitraffic-User header

PIRKANMAA = "FI-11"  # ISO 3166-2, as the CAP areas' geocode
PEDESTRIAN_EVENT = "pedestrianSafety"  # FMI's eventCode for a pedestrian weather (slipperiness) warning
CAP_MAX_AGE = timedelta(hours=2)
ROAD_MAX_AGE = timedelta(minutes=30)
FORECAST_MAX_AGE = timedelta(hours=3)
HOLD = timedelta(hours=3)  # paving stays icy after the reasons end; each level is held on its own
RULE_AHEAD = timedelta(hours=12)
REFREEZE_C = 1.0  # paving can freeze while the air is still at +1 °C
WET_LOOKBACK_H = 6
WET_WARM_HOURS = 3  # this many of the hours before above +1 °C count as a wet spell, as rain does
WET_MM = 0.05  # water on the road surface, mm
# Real ice at the road station. Its friction reads about 0.7 on a wet salted road (the saved reply of 16 Dec 2026);
# 0.3 and below is the usual "slippery" line for these sensors, so only that counts as clearly low.
LOW_FRICTION = 0.3
ICE_WORDS = re.compile(r"\b(ice|icy|frost|hoar|slippery)", re.IGNORECASE)  # in the station's warnings and surface words
NOTE = "Square-wide estimate: the square's own paving is not measured, and whether it is heated or gritted is unknown"

_ATOM = {"atom": "http://www.w3.org/2005/Atom"}
_CAP = {"cap": "urn:oasis:names:tc:emergency:cap:1.2"}


@dataclass(frozen=True)
class PedestrianWarning:
    onset: datetime
    expires: datetime
    headline: str


@dataclass(frozen=True)
class RoadReading:
    measured_at: datetime
    surface_c: list[float]  # the two road surface sensors
    water_mm: list[float]
    ice_mm: list[float]
    friction: list[float]  # 0 to 1; about 0.3 and below is slippery (LOW_FRICTION)
    warnings: list[str]  # the station's own warning texts that aren't "OK"
    conditions: list[str]  # its words for the surface, such as "Wet and salty"


@dataclass(frozen=True)
class Fetched[T]:
    """A source's last good reading and when it was fetched."""

    value: T
    fetched_at: datetime


def _time(text: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")) if text else None
    except ValueError:
        return None


def parse_cap_feed(text: str) -> list[PedestrianWarning] | None:
    """Pedestrian weather warnings for Pirkanmaa in FMI's CAP Atom feed; None if the feed isn't readable.

    A warning is an info block with eventCode pedestrianSafety and an area with geocode FI-11. Cancelled and
    non-actual alerts are skipped; each alert gives one warning, with the English headline where there is one.
    """
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return None
    if root.tag != "{http://www.w3.org/2005/Atom}feed":
        return None
    warnings = []
    for alert in root.iterfind("atom:entry/atom:content/cap:alert", {**_ATOM, **_CAP}):
        if alert.findtext("cap:status", namespaces=_CAP) != "Actual":
            continue
        if alert.findtext("cap:msgType", namespaces=_CAP) == "Cancel":
            continue
        found: PedestrianWarning | None = None
        for info in alert.iterfind("cap:info", _CAP):
            events = {e.findtext("cap:value", namespaces=_CAP) for e in info.iterfind("cap:eventCode", _CAP)}
            areas = {g.findtext("cap:value", namespaces=_CAP) for g in info.iterfind("cap:area/cap:geocode", _CAP)}
            onset = _time(
                info.findtext("cap:onset", namespaces=_CAP) or info.findtext("cap:effective", namespaces=_CAP)
            )
            expires = _time(info.findtext("cap:expires", namespaces=_CAP))
            if PEDESTRIAN_EVENT not in events or PIRKANMAA not in areas or onset is None or expires is None:
                continue
            headline = info.findtext("cap:headline", default="", namespaces=_CAP)
            if found is None or info.findtext("cap:language", namespaces=_CAP) == "en-GB":
                found = PedestrianWarning(onset, expires, headline)
        if found is not None:
            warnings.append(found)
    return warnings


def parse_road_station(text: str) -> RoadReading | None:
    """The ice values of one Digitraffic road weather station reply; None if it has no surface temperature."""
    try:
        sensors = {s["name"]: s for s in json.loads(text)["sensorValues"]}
    except (ValueError, KeyError, TypeError):
        return None

    def values(*names: str) -> list[float]:
        return [float(sensors[n]["value"]) for n in names if n in sensors and sensors[n].get("value") is not None]

    def words(*names: str) -> list[str]:
        return [
            str(sensors[n]["sensorValueDescriptionEn"])
            for n in names
            if sensors.get(n, {}).get("sensorValueDescriptionEn")
        ]

    surface = values("TIE_1", "TIE_2")
    times = [t for n in ("TIE_1", "TIE_2") if n in sensors and (t := _time(sensors[n].get("measuredTime")))]
    if not surface or not times:
        return None
    return RoadReading(
        measured_at=max(times),
        surface_c=surface,
        water_mm=values("VEDEN_MÄÄRÄ1", "VEDEN_MÄÄRÄ2"),
        ice_mm=values("JÄÄN_MÄÄRÄ1", "JÄÄN_MÄÄRÄ2"),
        friction=values("KITKA1", "KITKA2"),
        warnings=[w for w in words("VAROITUS_1", "VAROITUS_2") if w != "OK"],
        conditions=words("KELI_1", "KELI_2"),
    )


def refreeze_at(hours: list[tuple[datetime, float, float | None]], now: datetime) -> datetime | None:
    """The first hour within RULE_AHEAD of `now` when the air falls through +1 °C after a wet spell, or None.

    `hours` are (time, air temperature, precipitation in the hour) in time order. A wet spell is rain in the
    WET_LOOKBACK_H hours up to the crossing, or the air above +1 °C for WET_WARM_HOURS of them.
    """
    for (_, before, _), (t, temp, _) in zip(hours, hours[1:], strict=False):
        if not (before > REFREEZE_C >= temp) or not (now - timedelta(minutes=30) < t <= now + RULE_AHEAD):
            continue
        spell = [h for h in hours if t - timedelta(hours=WET_LOOKBACK_H) <= h[0] <= t]
        rain = any((mm or 0.0) > 0 for _, _, mm in spell)
        warm = sum(temp_c > REFREEZE_C for when, temp_c, _ in spell if when < t) >= WET_WARM_HOURS
        if rain or warm:
            return t
    return None


def _local(t: datetime) -> str:
    return helsinki(t).strftime("%a %H:%M")


def _c(v: float) -> str:
    return f"{v:.1f} °C".replace("-", "−")


def road_ice(r: RoadReading) -> str | None:
    """Why the road station shows real ice, in plain words; None if it doesn't."""
    if any(v > 0 for v in r.ice_mm):
        return f"Ice on the road surface at Rautaharkko, {_c(min(r.surface_c))}"
    if r.friction and min(r.friction) <= LOW_FRICTION:
        return f"Low friction ({min(r.friction):.2f}) on the road surface at Rautaharkko, {_c(min(r.surface_c))}"
    said = [w for w in r.warnings + r.conditions if ICE_WORDS.search(w)]
    if said:
        return f"The road station at Rautaharkko reports {', '.join(said).lower()}, {_c(min(r.surface_c))}"
    return None


def road_wet_freezing(r: RoadReading) -> bool:
    """A wet surface at or below 0 °C: on a salted road no sign of ice by itself."""
    return min(r.surface_c) <= 0 and any(v >= WET_MM for v in r.water_mm)


class _Level:
    """One level's reasons this time and its hold."""

    def __init__(self) -> None:
        self.last_reason_at: datetime | None = None
        self.since: datetime | None = None  # when the current run of this level began
        self.reasons: list[str] = []
        self.starts: list[datetime] = []
        self.ends: list[datetime] = []

    def add(self, reason: str, start: datetime, end: datetime | None = None) -> None:
        self.reasons.append(reason)
        self.starts.append(start)
        if end is not None:
            self.ends.append(end)

    def held_until(self, ended: datetime) -> None:
        """A reason that ended at `ended` still holds this level until `ended` + HOLD."""
        self.last_reason_at = max(self.last_reason_at or ended, ended)

    def settle(self, now: datetime) -> tuple[list[str], datetime | None, datetime | None]:
        """This level's reasons (or its hold), since and until; clears the reasons for next time."""
        reasons, starts, ends = self.reasons, self.starts, self.ends
        self.reasons, self.starts, self.ends = [], [], []
        until: datetime | None = None
        if reasons:
            held = self.last_reason_at is not None and now - self.last_reason_at <= HOLD
            self.since = self.since if held else min(starts, default=now)
            self.last_reason_at = now
            if len(ends) == len(reasons):  # every reason has a known end
                until = max(ends) + HOLD
        elif self.last_reason_at is not None and now - self.last_reason_at <= HOLD:
            until = self.last_reason_at + HOLD
            reasons = [f"Held until {_local(until)}: paving stays icy for a while after the reasons end"]
        if not reasons:
            self.since = None
        return reasons, self.since if reasons else None, until


class IceWatch:
    """Combines the sources into the two levels and holds each for HOLD after its last reason ends."""

    def __init__(self) -> None:
        self.local = _Level()
        self.regional = _Level()

    def reset(self) -> None:
        self.local, self.regional = _Level(), _Level()

    def banner(
        self,
        now: datetime,
        warnings: Fetched[list[PedestrianWarning]] | None,
        road: Fetched[RoadReading] | None,
        refreeze: datetime | None,
        forecast_fetched_at: datetime | None,
        forecast_name: str = "Our forecast rule",
    ) -> IceBanner:
        sources = []

        # FMI's warning: region-wide, so regional
        if warnings is None or now - warnings.fetched_at > CAP_MAX_AGE:
            sources.append(
                IceSource(
                    name="FMI pedestrian warning",
                    state=IceSourceState.UNKNOWN,
                    values={},
                    fetched_at=warnings.fetched_at if warnings else None,
                )
            )
        else:
            now_on = [w for w in warnings.value if w.onset <= now < w.expires]
            later = [w for w in warnings.value if w.onset > now]
            for w in warnings.value:  # a warning that ended within the hold still holds the notice
                if w.expires <= now and now - w.expires <= HOLD and w.onset < w.expires:
                    self.regional.held_until(w.expires)
            for w in now_on:
                self.regional.add(f"FMI pedestrian warning for Pirkanmaa until {_local(w.expires)}", w.onset, w.expires)
            values: dict[str, str | float] = {}
            if now_on or later:
                w = (now_on or later)[0]
                values = {"from": _local(w.onset), "until": _local(w.expires), "headline": w.headline}
            sources.append(
                IceSource(
                    name="FMI pedestrian warning",
                    state=IceSourceState.ACTIVE if now_on else IceSourceState.CLEAR,
                    values=values,
                    fetched_at=warnings.fetched_at,
                )
            )

        # The road station: real ice is local, only wet at or below zero is regional. It raises only, so
        # without either it reads "no ice seen", not clear
        if road is None or now - road.fetched_at > ROAD_MAX_AGE:
            sources.append(
                IceSource(
                    name="Road surface, Rautaharkko",
                    state=IceSourceState.UNKNOWN,
                    values={},
                    fetched_at=road.fetched_at if road else None,
                )
            )
        else:
            r = road.value
            iced = road_ice(r)
            wet = iced is None and road_wet_freezing(r)
            if iced:
                self.local.add(iced, r.measured_at)
            elif wet:
                self.regional.add(
                    f"Wet salted road at Rautaharkko at {_c(min(r.surface_c))}, no ice seen", r.measured_at
                )
            values = {"surface_c": min(r.surface_c), "measured_at": r.measured_at.isoformat()}
            if r.water_mm:
                values["water_mm"] = max(r.water_mm)
            if r.ice_mm:
                values["ice_mm"] = max(r.ice_mm)
            if r.friction:
                values["friction"] = min(r.friction)
            if r.conditions:
                values["surface"] = ", ".join(r.conditions)
            if r.warnings:
                values["station_warning"] = ", ".join(r.warnings)
            sources.append(
                IceSource(
                    name="Road surface, Rautaharkko",
                    state=IceSourceState.ACTIVE if iced or wet else IceSourceState.CLEAR,
                    values=values,
                    fetched_at=road.fetched_at,
                )
            )

        # Our forecast rule: local
        if forecast_fetched_at is None or now - forecast_fetched_at > FORECAST_MAX_AGE:
            sources.append(
                IceSource(name=forecast_name, state=IceSourceState.UNKNOWN, values={}, fetched_at=forecast_fetched_at)
            )
        else:
            if refreeze is not None:
                self.local.add(
                    f"Refreeze expected around {_local(refreeze)}: the air falls through +1 °C after a wet spell",
                    refreeze,
                )
            sources.append(
                IceSource(
                    name=forecast_name,
                    state=IceSourceState.ACTIVE if refreeze else IceSourceState.CLEAR,
                    values={"refreeze_at": _local(refreeze)} if refreeze else {},
                    fetched_at=forecast_fetched_at,
                )
            )

        local, local_since, local_until = self.local.settle(now)
        regional, regional_since, regional_until = self.regional.settle(now)
        level, since, until = (
            (IceLevel.LOCAL, local_since, local_until)
            if local
            else (IceLevel.REGIONAL, regional_since, regional_until)
            if regional
            else (IceLevel.NONE, None, None)
        )
        return IceBanner(
            level=level,
            reasons=[IceReason(level=IceLevel.LOCAL, text=t) for t in local]
            + [IceReason(level=IceLevel.REGIONAL, text=t) for t in regional],
            since=since,
            until=until,
            sources=sources,
            note=NOTE,
        )
