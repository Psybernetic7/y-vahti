"""The Cold Map forecast: when the square turns dangerous in the coming hours, square-wide and per zone.

Each forecast hour gets the Cold Map for its wind direction, from shelter maps cached by 10° of direction so the
live Cold Map is never touched. Wind chill falls as the wind rises, so the coldest cell is the one with the most
wind left after shelter; no hour needs a full grid. Pure: `now` comes from the caller, no I/O (ADR 0001).
"""

import json
import math
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
from pyproj import Transformer

from yovahti.coldmap import CELL_M, ColdMap, Obstacle
from yovahti.contracts import (
    AlarmBand,
    AmbientWeather,
    ColdMapForecast,
    ForecastAssumptions,
    ForecastHour,
    ZoneForecast,
    ZoneHour,
)
from yovahti.weather import ForecastStep, Weather, wind_chill_c

ZONES_FILE = Path(__file__).resolve().parents[3] / "geodata" / "market-zones.geojson"
FORECAST_SOURCE = "FMI edited point forecast, place=tampere, hourly"
SCENARIO_SOURCE = "Demo scenario: a scripted cold snap, not a real forecast"

# --- Assumptions, not confirmed. The viewer shows them as such. ---------------------------------
PATROL_RESPONSE_MIN = 8.0  # how fast a patrol can reach a spot; placeholder until security tells us
# City centre stations minus Siilinkari, from one week of station data (9 to 16 Dec 2026); approved by Timo on
# 2026-12-16. The forecast only: the live Cold Map and the live alarm still use Siilinkari as is.
TEMP_OFFSET_C = -0.4
WIND_RATIO = 1.0  # city centre wind / Siilinkari wind; not calibrated, the export had no wind
# (lowest wind chill in the band, Patrol Alert cap, target to reach the person), minutes; mildest band first.
# The targets tighten as it gets colder, so colder hours need a faster patrol.
BANDS: list[tuple[float, float, float]] = [
    (0.0, 10.0, 20.0),
    (-10.0, 8.0, 17.0),
    (-20.0, 6.0, 14.0),
    (-28.0, 5.0, 12.0),
    (-math.inf, 4.0, 10.0),
]

SEAM_FADE_H = 6.0  # the gap to the latest observation fades to nothing over this many hours
SEAM_MAX_AGE_H = 1.0  # an older observation is no seam
HYSTERESIS_C = 1.0  # leave a colder band only once the wind chill is this far into the milder one
DEFAULT_HOURS = 12
MAX_HOURS = 72
DIR_BIN_DEG = 10.0

_to_3067 = Transformer.from_crs(4326, 3067, always_xy=True)


@dataclass(frozen=True)
class Zone:
    zone_id: str
    name: str
    rings: list[list[tuple[float, float]]]  # EPSG:3067; the first is the outline, any others are holes


def load_zones(path: Path = ZONES_FILE) -> list[Zone]:
    """The zones of a GeoJSON FeatureCollection of Polygons with `id` and `name`; none if the file is missing or bad.

    A feature that isn't such a polygon is skipped.
    """
    try:
        features = json.loads(path.read_text(encoding="utf-8"))["features"]
    except (OSError, ValueError, KeyError, TypeError):
        return []
    zones = []
    for f in features if isinstance(features, list) else []:
        try:
            props, geometry = f["properties"], f["geometry"]
            if geometry["type"] != "Polygon" or not props["id"] or not props["name"]:
                continue
            rings = [
                [_to_3067.transform(float(lon), float(lat)) for lon, lat, *_ in ring]
                for ring in geometry["coordinates"]
            ]
        except (KeyError, TypeError, ValueError):
            continue
        if rings and len(rings[0]) >= 3:
            zones.append(Zone(str(props["id"]), str(props["name"]), rings))
    return zones


def band_of(wind_chill: float) -> int:
    """The index into BANDS of the band this wind chill falls in."""
    return next(i for i, (lowest, _, _) in enumerate(BANDS) if wind_chill >= lowest)


def band_after(wind_chill: float, previous: int | None) -> int:
    """The band for this hour given the last hour's: colder at once, milder only HYSTERESIS_C past the edge."""
    band = band_of(wind_chill)
    if previous is None or band >= previous:
        return band
    return min(previous, band_of(wind_chill - HYSTERESIS_C))


def response_needed_min(band: int) -> float:
    """How fast a patrol must reach a person in this band: the target to reach them minus the Patrol Alert cap."""
    _, cap, target = BANDS[band]
    return target - cap


def seam_c(steps: list[ForecastStep], observed: tuple[Weather, datetime] | None, now: datetime) -> float | None:
    """The observed temperature minus the forecast's for the hour nearest `now`; None without a recent observation."""
    if observed is None or not steps or abs(now - observed[1]) > timedelta(hours=SEAM_MAX_AGE_H):
        return None
    nearest = min(steps, key=lambda s: abs(s.time - now))
    return observed[0].temp_c - nearest.weather.temp_c


def corrected(step: ForecastStep, seam: float | None, now: datetime) -> Weather:
    """The forecast Ambient Weather after the seam (fading out), the temperature offset and the wind ratio."""
    hours_ahead = max((step.time - now).total_seconds() / 3600, 0.0)
    fade = max(1.0 - hours_ahead / SEAM_FADE_H, 0.0)
    w = step.weather
    return replace(w, temp_c=w.temp_c + (seam or 0.0) * fade + TEMP_OFFSET_C, wind_ms=w.wind_ms * WIND_RATIO)


def _inside(rings: list[list[tuple[float, float]]], e: np.ndarray, n: np.ndarray) -> np.ndarray:
    """Even-odd test of the points (e, n) against every ring, so holes stay out."""
    inside = np.zeros(e.shape, dtype=bool)
    for ring in rings:
        for (ae, an), (be, bn) in zip(ring, ring[1:] + ring[:1], strict=True):
            if an == bn:
                continue
            crosses = (an > n) != (bn > n)
            x = ae + (n - an) * (be - ae) / (bn - an)
            inside ^= crosses & (e < x)
    return inside


@dataclass(frozen=True)
class Shelter:
    """What one wind direction's Cold Map says about the hours that blow from it, as shares of Ambient wind."""

    cold_map: ColdMap | None
    most: float  # the most exposed open cell
    median: float
    zone_most: dict[str, float | None]  # per zone; None if it has no open cell on the grid


class ShelterCache:
    """Cold Maps by 10° of wind direction, built on first use. Make a new one when the obstacles change."""

    def __init__(self, bounds: tuple[float, float, float, float] | None, obstacles: list[Obstacle], zones: list[Zone]):
        self.bounds, self.obstacles, self.zones = bounds, obstacles, zones
        self._by_bin: dict[int, Shelter] = {}
        self._masks: dict[str, np.ndarray] | None = None

    def shelter(self, wind_dir_deg: float) -> Shelter:
        key = round(wind_dir_deg / DIR_BIN_DEG) % round(360 / DIR_BIN_DEG)
        if key not in self._by_bin:
            self._by_bin[key] = self._build(key * DIR_BIN_DEG)
        return self._by_bin[key]

    def _build(self, wind_dir_deg: float) -> Shelter:
        if self.bounds is None:  # no grid: everywhere gets the Ambient wind
            return Shelter(None, 1.0, 1.0, {z.zone_id: None for z in self.zones})
        cold_map = ColdMap(self.bounds, self.obstacles, wind_dir_deg)
        factor = cold_map.factor
        masks = self._zone_masks(cold_map)
        open_cells = factor[~np.isnan(factor)]
        zone_most: dict[str, float | None] = {}
        for z in self.zones:
            values = factor[masks[z.zone_id] & ~np.isnan(factor)]
            zone_most[z.zone_id] = float(values.max()) if values.size else None
        most = float(open_cells.max()) if open_cells.size else 1.0
        median = float(np.median(open_cells)) if open_cells.size else 1.0
        return Shelter(cold_map, most, median, zone_most)

    def _zone_masks(self, cold_map: ColdMap) -> dict[str, np.ndarray]:
        """Which cells have their centre inside each zone. Every direction's grid is the same, so this runs once."""
        if self._masks is None:
            cols, rows = np.meshgrid(np.arange(cold_map.cols), np.arange(cold_map.rows))
            e = cold_map.origin[0] + (cols + 0.5) * CELL_M
            n = cold_map.origin[1] + (rows + 0.5) * CELL_M
            self._masks = {z.zone_id: _inside(z.rings, e, n) for z in self.zones}
        return self._masks


def steps_ahead(steps: list[ForecastStep], now: datetime, hours: int = MAX_HOURS) -> list[ForecastStep]:
    """Up to `hours` (at most MAX_HOURS) forecast hours, from the hour nearest `now` on."""
    return [s for s in steps if s.time > now - timedelta(minutes=30)][: max(min(hours, MAX_HOURS), 0)]


def _round(v: float) -> float:
    return round(v, 1)


def forecast(
    steps: list[ForecastStep],
    cache: ShelterCache,
    now: datetime,
    hours: int = DEFAULT_HOURS,
    observed: tuple[Weather, datetime] | None = None,
    fetched_at: datetime | None = None,
    scenario: bool = False,
) -> ColdMapForecast:
    """The forecast for up to `hours` hours from the hour nearest `now`, square-wide and per zone.

    `observed` is the latest live observation and its time, for the temperature seam.
    """
    seam = seam_c(steps, observed, now)
    ahead = steps_ahead(steps, now, hours)
    square: list[ForecastHour] = []
    zone_hours: dict[str, list[ZoneHour]] = {z.zone_id: [] for z in cache.zones}
    square_band: int | None = None
    zone_band: dict[str, int | None] = {z.zone_id: None for z in cache.zones}
    for step in ahead:
        weather = corrected(step, seam, now)
        shelter = cache.shelter(weather.wind_dir_deg)
        worst = wind_chill_c(weather.temp_c, weather.wind_ms * shelter.most)
        square_band = band_after(worst, square_band)
        need = response_needed_min(square_band)
        square.append(
            ForecastHour(
                time=step.time,
                weather=AmbientWeather(
                    temp_c=_round(weather.temp_c), wind_ms=_round(weather.wind_ms), wind_dir_deg=weather.wind_dir_deg
                ),
                worst_wind_chill_c=_round(worst),
                median_wind_chill_c=_round(wind_chill_c(weather.temp_c, weather.wind_ms * shelter.median)),
                band=square_band,
                response_needed_min=need,
                flagged=need < PATROL_RESPONSE_MIN,
            )
        )
        for z in cache.zones:
            most = shelter.zone_most[z.zone_id]
            if most is None:
                zone_hours[z.zone_id].append(ZoneHour(time=step.time, flagged=False))
                continue
            zone_worst = wind_chill_c(weather.temp_c, weather.wind_ms * most)
            band = zone_band[z.zone_id] = band_after(zone_worst, zone_band[z.zone_id])
            need = response_needed_min(band)
            zone_hours[z.zone_id].append(
                ZoneHour(
                    time=step.time,
                    worst_wind_chill_c=_round(zone_worst),
                    band=band,
                    response_needed_min=need,
                    flagged=need < PATROL_RESPONSE_MIN,
                )
            )

    def first_flagged(hours_: list[ForecastHour] | list[ZoneHour]) -> datetime | None:
        return next((h.time for h in hours_ if h.flagged), None)

    return ColdMapForecast(
        source=SCENARIO_SOURCE if scenario else FORECAST_SOURCE,
        scenario=scenario,
        fetched_at=fetched_at,
        computed_at=now,
        seam_c=None if seam is None else _round(seam),
        assumptions=ForecastAssumptions(
            confirmed=False,
            patrol_response_min=PATROL_RESPONSE_MIN,
            temp_offset_c=TEMP_OFFSET_C,
            wind_ratio=WIND_RATIO,
            bands=[
                AlarmBand(
                    lowest_wind_chill_c=None if math.isinf(lowest) else lowest,
                    patrol_alert_cap_min=cap,
                    target_to_reach_min=target,
                    response_needed_min=target - cap,
                )
                for lowest, cap, target in BANDS
            ],
        ),
        first_flagged_at=first_flagged(square),
        hours=square,
        zones=[
            ZoneForecast(
                zone_id=z.zone_id,
                name=z.name,
                first_flagged_at=first_flagged(zone_hours[z.zone_id]),
                hours=zone_hours[z.zone_id],
            )
            for z in cache.zones
        ],
    )


def forecast_step_at(steps: list[ForecastStep], at: datetime) -> ForecastStep | None:
    """The forecast hour within half an hour of `at`, or None."""
    nearest = min(steps, key=lambda s: abs(s.time - at), default=None)
    return nearest if nearest is not None and abs(nearest.time - at) <= timedelta(minutes=30) else None


def cold_snap(start: datetime, hours: int = 24) -> list[ForecastStep]:
    """The demo's scripted cold snap from `start`: two mild wet hours, then a steady fall to -20 °C by hour 12
    while the wind turns from south to west and rises from 4 to 9 m/s. Not a real forecast."""
    steps = []
    for h in range(hours + 1):
        k = min(max((h - 1) / 11, 0.0), 1.0)  # 0 until hour 1, 1 from hour 12
        weather = Weather(temp_c=1.5 - 21.5 * k, wind_ms=4.0 + 5.0 * k, wind_dir_deg=180.0 + 90.0 * k)
        rain = 0.8 if h < 2 else 0.0
        steps.append(ForecastStep(start + timedelta(hours=h), weather, rain, None, None, 100.0 if h < 3 else 20.0))
    return steps
