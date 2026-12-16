"""Tampere's live Ambient Weather and its forecast from FMI open data: simple stored queries, no key needed.

The place=tampere observation station is about 2.5 km north-west of Keskustori and observes every 10 minutes.
The forecast is FMI's edited forecast for a model point about 1.4 km east of Keskustori, hourly, 72 h ahead.
"""

import math
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import datetime

from yovahti.weather import ForecastStep, Weather

FMI_URL = (
    "https://opendata.fmi.fi/wfs?service=WFS&version=2.0.0&request=getFeature"
    "&storedquery_id=fmi::observations::weather::simple&place=tampere"
    "&parameters=t2m,ws_10min,wd_10min&timestep=10"
)
POLL_S = 600  # FMI observes every 10 minutes

FMI_FORECAST_URL = (
    "https://opendata.fmi.fi/wfs?service=WFS&version=2.0.0&request=getFeature"
    "&storedquery_id=fmi::forecast::edited::weather::scandinavia::point::simple&place=tampere"
    "&parameters=Temperature,WindSpeedMS,WindDirection,Precipitation1h,DewPoint,Humidity,TotalCloudCover&timestep=60"
)
FORECAST_POLL_S = 3600  # FMI updates the forecast several times a day, the nearest hours most often

_NS = {"BsWfs": "http://xml.fmi.fi/schema/wfs/2.0"}
_PARAMS = ("t2m", "ws_10min", "wd_10min")
_FORECAST_WEATHER = ("Temperature", "WindSpeedMS", "WindDirection")
_FORECAST_EXTRA = ("Precipitation1h", "DewPoint", "Humidity", "TotalCloudCover")


def _values_by_time(text: str, params: tuple[str, ...]) -> dict[str, dict[str, float]] | None:
    """Each time step's finite values of `params`, keyed by the ISO time text; None if the reply isn't XML."""
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return None
    steps: dict[str, dict[str, float]] = defaultdict(dict)
    for el in root.iterfind(".//BsWfs:BsWfsElement", _NS):
        time, name, value = (
            el.findtext(f"BsWfs:{tag}", namespaces=_NS) for tag in ("Time", "ParameterName", "ParameterValue")
        )
        if time and name in params and value:
            try:
                v = float(value)
            except ValueError:
                continue
            if math.isfinite(v):
                steps[time][name] = v
    return steps


def _utc(time: str) -> datetime:
    return datetime.fromisoformat(time.replace("Z", "+00:00"))


def parse_fmi(text: str) -> tuple[Weather, datetime] | None:
    """The latest time step whose three values are all present and not NaN, or None if there is none."""
    steps = _values_by_time(text, _PARAMS) or {}
    for time in sorted(steps, reverse=True):  # ISO times in UTC sort as text
        s = steps[time]
        if len(s) == len(_PARAMS):
            return Weather(temp_c=s["t2m"], wind_ms=s["ws_10min"], wind_dir_deg=s["wd_10min"] % 360), _utc(time)
    return None


def parse_fmi_forecast(text: str) -> list[ForecastStep]:
    """The forecast's hours in time order. An hour without temperature, wind speed or wind direction is left out."""
    steps = _values_by_time(text, _FORECAST_WEATHER + _FORECAST_EXTRA) or {}
    forecast = []
    for time in sorted(steps):
        s = steps[time]
        if not all(p in s for p in _FORECAST_WEATHER):
            continue
        weather = Weather(temp_c=s["Temperature"], wind_ms=s["WindSpeedMS"], wind_dir_deg=s["WindDirection"] % 360)
        forecast.append(
            ForecastStep(
                time=_utc(time),
                weather=weather,
                precipitation_mm=s.get("Precipitation1h"),
                dew_point_c=s.get("DewPoint"),
                humidity_pct=s.get("Humidity"),
                cloud_cover_pct=s.get("TotalCloudCover"),
            )
        )
    return forecast
