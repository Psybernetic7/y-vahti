"""Warm Places and whether they are open. Hours are OpenStreetMap `opening_hours` strings.

Only the simple forms found in geodata/warm-places.geojson are understood. Anything else, and
missing hours, counts as closed: guiding someone to a locked door is worse than not guiding them.
"""

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

WARM_PLACES_FILE = Path(__file__).resolve().parents[3] / "geodata" / "warm-places.geojson"

_DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]
_DAY = f"(?:{'|'.join(_DAYS)})"
_DAY_ITEM = f"(?:PH|{_DAY}(?:-{_DAY})?)"
_RULE = re.compile(rf"({_DAY_ITEM}(?:,{_DAY_ITEM})*) ([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-4]):([0-5]\d)")

Week = list[list[tuple[int, int]]]  # per weekday: (opens, closes) in minutes; past 1440 = the next day


@dataclass(frozen=True)
class WarmPlace:
    name: str
    kind: str
    e: float  # EPSG:3067
    n: float
    opening_hours: str | None


def load_warm_places(path: Path = WARM_PLACES_FILE) -> list[WarmPlace]:
    props = [f["properties"] for f in json.loads(path.read_text(encoding="utf-8"))["features"]]
    return [WarmPlace(p["name"], p["kind"], p["e"], p["n"], p["opening_hours"]) for p in props]


def helsinki(t: datetime) -> datetime:
    """Local time in Europe/Helsinki. The EU daylight-saving rule is written out because zoneinfo
    has no time zone data on Windows unless the tzdata package is installed."""

    def last_sunday(month: int) -> datetime:  # 01:00 UTC; March and October both have 31 days
        d = datetime(utc.year, month, 31, 1, tzinfo=UTC)
        return d - timedelta(days=(d.weekday() + 1) % 7)

    utc = t.astimezone(UTC)
    summer = last_sunday(3) <= utc < last_sunday(10)
    return utc.astimezone(timezone(timedelta(hours=3 if summer else 2)))


def parse_hours(text: str) -> Week | None:
    """Opening hours per weekday, or None if the text is not one of the forms understood here:
    `24/7`, or rules like `Mo-Th 10:00-23:00` and `PH,Mo-Su 17:00-05:00` joined by `;` (a later rule
    replaces the earlier ones for its days) or `,` (it adds to them)."""
    if text.strip() == "24/7":
        return [[(0, 1440)] for _ in _DAYS]
    week: Week = [[] for _ in _DAYS]
    parts = re.split(r"(?<=\d)\s*([;,])\s*", text.strip())
    for separator, rule in zip([";", *parts[1::2]], parts[0::2], strict=True):
        m = _RULE.fullmatch(rule)
        if m is None:
            return None
        opens, closes = int(m[2]) * 60 + int(m[3]), int(m[4]) * 60 + int(m[5])
        if closes <= opens:
            closes += 1440
        # shortcut: there is no public holiday calendar, so PH is ignored next to ordinary days
        for item in (i for i in m[1].split(",") if i != "PH"):
            first, _, last = item.partition("-")
            a = _DAYS.index(first)
            for k in range((_DAYS.index(last or first) - a) % 7 + 1):
                day = week[(a + k) % 7]
                if separator == ";":
                    day.clear()
                day.append((opens, closes))
    return week


def is_open(place: WarmPlace, now: datetime) -> bool:
    week = parse_hours(place.opening_hours or "")
    if week is None:
        return False
    local = helsinki(now)
    minute, today = local.hour * 60 + local.minute, local.weekday()
    return any(a <= minute < b for a, b in week[today]) or any(minute + 1440 < b for _, b in week[today - 1])
