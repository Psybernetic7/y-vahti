"""The Cold Map forecast worked out from forecast hours: bands, seam, zones and flags. No network, no draft zones."""

import json
from datetime import UTC, datetime, timedelta

import numpy as np
import pytest

from yovahti import forecast as fc
from yovahti.coldmap import Obstacle
from yovahti.contracts import WeatherMode
from yovahti.engine import Engine
from yovahti.forecast import (
    MAX_HOURS,
    ShelterCache,
    Zone,
    band_after,
    band_of,
    corrected,
    forecast,
    load_zones,
    response_needed_min,
    seam_c,
)
from yovahti.poles import load_poles
from yovahti.weather import ForecastStep, Weather, wind_chill_c

T0 = datetime(2026, 12, 16, 18, tzinfo=UTC)
E0, N0 = 327500.0, 6822500.0  # near Keskustori, so the grid's north is the real one


def step(hour: int, temp_c: float, wind_ms: float = 0.0, wind_dir_deg: float = 0.0) -> ForecastStep:
    return ForecastStep(T0 + timedelta(hours=hour), Weather(temp_c, wind_ms, wind_dir_deg), 0.0, None, None, None)


def rect(e1: float, n1: float, e2: float, n2: float) -> list[tuple[float, float]]:
    return [(E0 + e1, N0 + n1), (E0 + e2, N0 + n1), (E0 + e2, N0 + n2), (E0 + e1, N0 + n2)]


# A 20 m wide, 5 m high wall with three zones: right behind it for a north wind, out in the open, and off the grid
WALL = Obstacle(list(zip(rect(10, 30, 30, 31), rect(10, 30, 30, 31)[1:] + rect(10, 30, 30, 31)[:1], strict=True)), 5.0)
LEE = Zone("zone_lee", "Behind the wall", [rect(15, 20, 25, 28)])
OPEN = Zone("zone_open", "Open ground", [rect(-25, 0, -15, 10)])
AWAY = Zone("zone_away", "Off the grid", [rect(1000, 0, 1010, 10)])
HALF = Zone("zone_half", "Mostly behind the wall", [rect(0, 20, 25, 28)])  # 10 of its 25 m stick out past the wall
BOUNDS = (E0, N0, E0 + 40, N0 + 40)


@pytest.fixture
def no_corrections(monkeypatch):
    """Take the placeholder corrections out, so a test's numbers are its own."""
    monkeypatch.setattr(fc, "TEMP_OFFSET_C", 0.0)
    monkeypatch.setattr(fc, "WIND_RATIO", 1.0)


@pytest.mark.parametrize(
    ("wind_chill", "band", "need"),
    [
        (5, 0, 10),
        (0, 0, 10),
        (-0.1, 1, 9),
        (-10, 1, 9),
        (-10.1, 2, 8),
        (-20, 2, 8),
        (-20.1, 3, 7),
        (-28, 3, 7),
        (-40, 4, 6),
    ],
)
def test_each_band_needs_its_target_minus_its_cap(wind_chill, band, need):
    assert band_of(wind_chill) == band
    assert response_needed_min(band) == need


def test_a_colder_band_applies_at_once_and_a_milder_one_only_a_degree_past_the_edge():
    assert band_after(-10.1, previous=1) == 2
    assert band_after(-9.5, previous=2) == 2  # half a degree milder than the edge: stays
    assert band_after(-8.9, previous=2) == 1
    assert band_after(-9.5, previous=None) == 1


def test_the_seam_starts_at_the_observed_gap_and_fades_out_over_six_hours(no_corrections):
    steps = [step(h, 0.0) for h in (0, 3, 6, 9)]
    seam = seam_c(steps, (Weather(-2.0, 0.0, 0.0), T0), T0)
    assert seam == -2.0
    assert [corrected(s, seam, T0).temp_c for s in steps] == [-2.0, -1.0, 0.0, 0.0]


def test_no_seam_without_a_recent_observation():
    steps = [step(0, 0.0)]
    assert seam_c(steps, None, T0) is None
    assert seam_c(steps, (Weather(-2.0, 0.0, 0.0), T0 - timedelta(hours=2)), T0) is None


def test_the_offset_and_the_wind_ratio_correct_the_forecast_and_the_seam_leaves_wind_alone(monkeypatch):
    monkeypatch.setattr(fc, "TEMP_OFFSET_C", -0.4)
    monkeypatch.setattr(fc, "WIND_RATIO", 0.5)
    weather = corrected(step(0, -10.0, 8.0, 200.0), seam=1.0, now=T0)
    assert weather == Weather(pytest.approx(-9.4), 4.0, 200.0)


def test_a_zone_behind_the_wall_is_milder_than_one_in_the_open_and_one_off_the_grid_has_no_values(no_corrections):
    cache = ShelterCache(BOUNDS, [WALL], [LEE, OPEN, AWAY])
    result = forecast([step(0, -15.0, 8.0, 0.0)], cache, T0)
    lee, open_, away = (z.hours[0] for z in result.zones)
    assert open_.worst_wind_chill_c == round(wind_chill_c(-15.0, 8.0), 1)  # nothing upwind: the Ambient wind chill
    assert lee.worst_wind_chill_c is not None and lee.worst_wind_chill_c > open_.worst_wind_chill_c
    assert away.worst_wind_chill_c is None and away.typical_wind_chill_c is None
    assert away.band is None and not away.flagged
    assert open_.typical_wind_chill_c == open_.worst_wind_chill_c  # nothing upwind anywhere in it
    assert result.hours[0].worst_wind_chill_c == open_.worst_wind_chill_c


def test_a_zone_is_flagged_by_its_typical_spot_and_keeps_its_most_exposed_one_as_a_detail(no_corrections):
    cache = ShelterCache(BOUNDS, [WALL], [HALF, OPEN])
    result = forecast([step(0, -12.0, 8.0, 0.0)], cache, T0)  # north wind: the wall shelters most of HALF
    half, open_ = (z.hours[0] for z in result.zones)
    assert half.worst_wind_chill_c == open_.worst_wind_chill_c == round(wind_chill_c(-12.0, 8.0), 1)  # -21.9
    assert half.typical_wind_chill_c is not None and half.typical_wind_chill_c > -20.0  # sheltered: band 2
    assert (half.band, half.response_needed_min, half.flagged) == (2, 8.0, False)
    assert (open_.band, open_.flagged) == (3, True)
    assert result.hours[0].flagged and result.zones[0].first_flagged_at is None  # the square goes by its worst spot


def test_with_the_wind_from_the_south_the_wall_no_longer_shelters_the_zone(no_corrections):
    cache = ShelterCache(BOUNDS, [WALL], [LEE, OPEN])
    lee, open_ = (z.hours[0] for z in forecast([step(0, -15.0, 8.0, 180.0)], cache, T0).zones)
    assert lee.worst_wind_chill_c == open_.worst_wind_chill_c


def test_flags_hold_through_a_small_mild_spell_and_each_zone_gets_its_first_flagged_hour(no_corrections):
    cache = ShelterCache(BOUNDS, [WALL], [OPEN])
    # Calm air, so the wind chill is the temperature: band 2, then 3 (flagged), held at -19.5, left at -18.5
    temps = [-19.0, -21.0, -19.5, -18.5, -25.0]
    result = forecast([step(h, t) for h, t in enumerate(temps)], cache, T0)
    assert [h.flagged for h in result.hours] == [False, True, True, False, True]
    assert [h.band for h in result.hours] == [2, 3, 3, 2, 3]
    assert result.first_flagged_at == T0 + timedelta(hours=1)
    assert result.zones[0].first_flagged_at == T0 + timedelta(hours=1)


def test_nothing_flagged_gives_no_first_flagged_hour(no_corrections):
    result = forecast([step(0, -5.0)], ShelterCache(BOUNDS, [], [OPEN]), T0)
    assert result.first_flagged_at is None and result.zones[0].first_flagged_at is None


def test_the_forecast_starts_at_the_hour_nearest_now_and_is_capped_at_72_hours():
    steps = [step(h, -5.0) for h in range(90)]
    cache = ShelterCache(None, [], [])
    now = T0 + timedelta(hours=2, minutes=10)
    assert [h.time for h in forecast(steps, cache, now, hours=3).hours] == [T0 + timedelta(hours=h) for h in (2, 3, 4)]
    assert len(forecast(steps, cache, now, hours=500).hours) == MAX_HOURS


def test_the_assumptions_are_marked_unconfirmed_and_list_every_band():
    a = forecast([], ShelterCache(None, [], []), T0).assumptions
    assert a.confirmed is False and a.patrol_response_min == fc.PATROL_RESPONSE_MIN
    assert [b.response_needed_min for b in a.bands] == [10, 9, 8, 7, 6]
    assert a.bands[-1].lowest_wind_chill_c is None


def test_directions_within_the_same_10_degrees_share_one_shelter_map():
    cache = ShelterCache(BOUNDS, [WALL], [])
    assert cache.shelter(88.0) is cache.shelter(92.0)
    assert cache.shelter(96.0) is not cache.shelter(92.0)


def test_a_forecast_leaves_the_live_cold_map_alone():
    engine = Engine(Weather(-10.0, 6.0, 200.0), poles=load_poles())
    live, version = engine.cold_map, engine.cold_map_version
    assert live is not None
    factor = live.factor.copy()
    engine.cold_map_forecast([step(h, -20.0, 9.0, 90.0 + 40 * h) for h in range(4)], T0)
    assert engine.cold_map is live and engine.cold_map_version == version
    assert np.array_equal(live.factor, factor, equal_nan=True) and live.wind_dir_deg == 200.0


def test_the_engine_seams_only_on_a_live_observation(no_corrections):
    engine = Engine(Weather(-3.0, 0.0, 0.0))
    steps = [step(0, -5.0)]
    assert engine.cold_map_forecast(steps, T0).seam_c is None  # fixed demo weather is no observation
    engine.set_weather(Weather(-3.0, 0.0, 0.0), WeatherMode.LIVE, T0)
    assert engine.cold_map_forecast(steps, T0).hours[0].weather.temp_c == -3.0


def test_zones_load_from_geojson_polygons_with_an_id_and_a_name(tmp_path):
    ring = [[23.76, 61.498], [23.761, 61.498], [23.761, 61.499], [23.76, 61.498]]
    features = [
        {
            "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [ring]},
            "properties": {"id": "z1", "name": "A"},
        },
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": ring[0]},
            "properties": {"id": "z2", "name": "B"},
        },
        {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]}, "properties": {"id": "z3"}},
    ]
    path = tmp_path / "zones.geojson"
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}), encoding="utf-8")
    zones = load_zones(path)
    assert [(z.zone_id, z.name) for z in zones] == [("z1", "A")]
    assert 327000 < zones[0].rings[0][0][0] < 328500  # converted to EPSG:3067 metres


@pytest.mark.parametrize("text", [None, "", "not json", '{"type": "FeatureCollection"}', "[1, 2]"])
def test_a_missing_or_broken_zones_file_gives_no_zones(tmp_path, text):
    path = tmp_path / "zones.geojson"
    if text is not None:
        path.write_text(text, encoding="utf-8")
    assert load_zones(path) == []
