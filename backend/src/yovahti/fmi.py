"""Tampere's live Ambient Weather from FMI open data: the simple observations stored query, no key needed.

The place=tampere station is about 2.5 km north-west of Keskustori and observes every 10 minutes.
"""

import math
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import datetime

from yovahti.weather import Weather

FMI_URL = (
    "https://opendata.fmi.fi/wfs?service=WFS&version=2.0.0&request=getFeature"
    "&storedquery_id=fmi::observations::weather::simple&place=tampere"
    "&parameters=t2m,ws_10min,wd_10min&timestep=10"
)
POLL_S = 600  # FMI observes every 10 minutes

_NS = {"BsWfs": "http://xml.fmi.fi/schema/wfs/2.0"}
_PARAMS = ("t2m", "ws_10min", "wd_10min")


def parse_fmi(text: str) -> tuple[Weather, datetime] | None:
    """The latest time step whose three values are all present and not NaN, or None if there is none."""
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return None
    steps: dict[str, dict[str, float]] = defaultdict(dict)
    for el in root.iterfind(".//BsWfs:BsWfsElement", _NS):
        time, name, value = (
            el.findtext(f"BsWfs:{tag}", namespaces=_NS) for tag in ("Time", "ParameterName", "ParameterValue")
        )
        if time and name in _PARAMS and value:
            try:
                v = float(value)
            except ValueError:
                continue
            if math.isfinite(v):
                steps[time][name] = v
    for time in sorted(steps, reverse=True):  # ISO times in UTC sort as text
        s = steps[time]
        if len(s) == len(_PARAMS):
            observed = datetime.fromisoformat(time.replace("Z", "+00:00"))
            return Weather(temp_c=s["t2m"], wind_ms=s["ws_10min"], wind_dir_deg=s["wd_10min"] % 360), observed
    return None
