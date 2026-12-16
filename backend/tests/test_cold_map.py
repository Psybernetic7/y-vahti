"""The Cold Map through the Engine: what a Track's local wind chill and score are, given stalls and wind.

Synthetic setup: one Pole at the middle of Keskustori (so the grid is the 30 m around it) and one stall
there, 4 m wide and 3 m deep. With wind from the south (180°) the spot just north of the stall is its lee.
"""

import json
import time
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pyproj import Transformer

from yovahti.alarm import band_of
from yovahti.app import app
from yovahti.coldmap import SCENERY_SHELTER, market_obstacles
from yovahti.contracts import SensorEvent, Stall
from yovahti.engine import Engine
from yovahti.export_schemas import SCHEMAS_DIR
from yovahti.layout import MARKET_FILE, load_market_scenery
from yovahti.poles import Pole, load_poles
from yovahti.routing import load_buildings
from yovahti.weather import Weather, wind_chill_c

T0 = datetime(2025, 12, 13, 1, 0, tzinfo=UTC)
E0, N0 = 327560.0, 6822580.0
SOUTH_WIND = Weather(temp_c=-15.2, wind_ms=6.4, wind_dir_deg=180)
AMBIENT_CHILL = wind_chill_c(-15.2, 6.4)
_to_wgs = Transformer.from_crs(3067, 4326, always_xy=True)


def stall(de=0.0, dn=0.0, stall_id="STALL_01", height_m=2.5):
    lon, lat = _to_wgs.transform(E0 + de, N0 + dn)
    return Stall(stall_id=stall_id, lon=lon, lat=lat, heading_deg=0, width_m=4, depth_m=3, height_m=height_m)


def make_engine(*stalls, weather=SOUTH_WIND):
    engine = Engine(weather, poles=[Pole("POLE_01", E0, N0)])
    engine.set_stalls(list(stalls))
    return engine


def lie_still(engine, spots, seconds=360):
    """Each spot (de, dn) holds one Track lying still; returns the last LiveState."""
    for s in range(0, seconds + 1, 2):
        t = T0 + timedelta(seconds=s)
        detections = []
        for i, (de, dn) in enumerate(spots):
            lon, lat = _to_wgs.transform(E0 + de, N0 + dn)
            detections.append(
                dict(sensor_track_id=f"s{i}", lon=lon, lat=lat, posture="lying", motion_level=0.03, breathing_bpm=12.0)
            )
        engine.ingest(SensorEvent(pole_id="POLE_01", timestamp=t, source="test", detections=detections), t)
        state = engine.step(t)
    return state


def by_spot(state, engine, spots):
    """The Incident for each spot, in the order of `spots`."""
    out = []
    for de, dn in spots:
        e, n = E0 + de, N0 + dn
        track = min(engine.tracks.values(), key=lambda t: (t.e - e) ** 2 + (t.n - n) ** 2)
        out.append(next(i for i in state.active_incidents if i.track_id == track.track_id))
    return out


def test_track_in_the_lee_of_a_stall_is_warmer_and_builds_risk_slower_than_an_exposed_one():
    # Lying still is timed by the wind chill at the spot. At -13 °C the lee spot is in the -10 to -20 °C band and
    # the open one in the next colder one, so this holds with the sliding times switched off too
    engine = make_engine(stall(), weather=replace(SOUTH_WIND, temp_c=-13.0))
    spots = [(0, 5), (15, 5)]  # 5 m north of the stall (downwind), and 15 m east of that (open)
    sheltered, exposed = by_spot(lie_still(engine, spots, seconds=130), engine, spots)
    assert sheltered.local_wind_chill_c is not None and exposed.local_wind_chill_c is not None
    assert band_of(sheltered.local_wind_chill_c) == 2 and band_of(exposed.local_wind_chill_c) == 3
    assert sheltered.freeze_risk_score < exposed.freeze_risk_score


def chill_at(engine, spot):
    """The local wind chill reported for a Track lying still at `spot`."""
    (incident,) = by_spot(lie_still(engine, [spot]), engine, [spot])
    return incident.local_wind_chill_c


def test_nothing_upwind_gives_the_ambient_wind_chill():
    # 5 m south of the stall is upwind of it, not in its lee
    assert chill_at(make_engine(stall()), (0, -5)) == round(AMBIENT_CHILL, 1)


def test_a_track_outside_the_grid_gets_the_ambient_wind_chill():
    # A 20 m tall stall would shelter 100 m downwind; but that is outside the Poles' box plus 30 m
    assert chill_at(make_engine(stall(height_m=20)), (0, 100)) == round(AMBIENT_CHILL, 1)


def test_a_track_inside_a_stall_gets_the_ambient_wind_chill():
    assert chill_at(make_engine(stall()), (0, 0)) == round(AMBIENT_CHILL, 1)


def test_saving_a_new_layout_moves_the_shelter_with_the_stall():
    engine = make_engine(stall())
    lee = (0, 5)
    version = engine.cold_map_version
    assert chill_at(engine, lee) > AMBIENT_CHILL
    engine.set_stalls([stall(de=20)])
    assert engine.cold_map_version != version
    assert chill_at(engine, lee) == round(AMBIENT_CHILL, 1)


# The edge of the lee, 12 m behind the stall: a 4 m wide shadow, so a few degrees of wind turn moves it a lot
EDGE_OF_LEE = (-1.0, 12)


def test_a_wind_turn_of_more_than_10_degrees_rebuilds_the_shelter():
    engine = make_engine(stall())
    version = engine.cold_map_version
    engine.set_weather(replace(SOUTH_WIND, wind_dir_deg=192))
    assert engine.cold_map_version > version
    assert chill_at(engine, EDGE_OF_LEE) == round(AMBIENT_CHILL, 1)  # the shadow has moved off the spot


def test_a_wind_turn_of_less_than_10_degrees_keeps_the_shelter_but_updates_the_version():
    engine = make_engine(stall())
    assert chill_at(engine, EDGE_OF_LEE) > AMBIENT_CHILL
    version = engine.cold_map_version
    engine.set_weather(replace(SOUTH_WIND, wind_dir_deg=188))
    assert engine.cold_map_version > version
    assert chill_at(engine, EDGE_OF_LEE) > AMBIENT_CHILL  # same shadow as built


def test_a_new_temperature_or_wind_speed_rescales_the_map_and_bumps_the_version():
    engine = make_engine(stall())
    version = engine.cold_map_version
    colder = replace(SOUTH_WIND, temp_c=-25.0, wind_ms=9.0)
    engine.set_weather(colder)
    assert engine.cold_map_version > version
    assert chill_at(engine, (0, 5)) > wind_chill_c(-25.0, 9.0)  # still sheltered, at the new values
    assert chill_at(engine, (0, 5)) < wind_chill_c(-15.2, 6.4)


def test_the_same_weather_again_is_not_a_change():
    engine = make_engine(stall())
    version = engine.cold_map_version
    engine.set_weather(SOUTH_WIND)
    assert engine.cold_map_version == version


def test_live_state_carries_the_version():
    engine = make_engine(stall())
    assert engine.step(T0).cold_map_version == engine.cold_map_version


def test_rebuilding_the_full_grid_with_real_buildings_and_stalls_takes_under_a_second():
    engine = Engine(SOUTH_WIND, poles=load_poles(), buildings=load_buildings())
    stalls = [stall(de=10 * i, dn=3 * (i % 5), stall_id=f"STALL_{i}") for i in range(40)]
    started = time.perf_counter()
    engine.set_stalls(stalls)
    engine.set_weather(replace(SOUTH_WIND, wind_dir_deg=250))
    assert (time.perf_counter() - started) / 2 < 1.0


def live_version(client):
    with client.websocket_connect("/ws/live") as ws:
        return ws.receive_json()["cold_map_version"]


def test_saving_a_layout_changes_the_cold_map_version(layout_file):
    layout = json.loads((SCHEMAS_DIR / "examples" / "site-layout.json").read_text(encoding="utf-8"))
    with TestClient(app) as client:
        before = live_version(client)
        assert client.put("/api/layout", json=layout).status_code == 200
        saved = live_version(client)
        assert saved != before
        assert (
            client.put(
                "/api/layout",
                json={"stalls": [], "sensor_units": [{**layout["sensor_units"][0], "mount_id": "NOWHERE"}]},
            ).status_code
            == 422
        )
        assert live_version(client) == saved  # a rejected layout changes nothing


def test_directly_behind_a_stall_the_wind_is_30_percent_of_ambient():
    behind = chill_at(make_engine(stall(dn=0.3)), (0, 2.3))  # 0.5 m past the stall's downwind face
    assert behind == pytest.approx(wind_chill_c(-15.2, 0.3 * 6.4), abs=0.3)


def test_the_lee_follows_the_wind_from_true_north_not_grid_north():
    # The EPSG:3067 grid is turned 2.8° from true north here. 25 m behind a 5 m tall stall that moves the
    # shadow's centre 1.2 m east: it covers 2.5 m east of the stall's centre line, where grid north would not
    engine = make_engine(stall(height_m=5))
    assert chill_at(engine, (2.5, 25.5)) > AMBIENT_CHILL


def scenery(kind, de=0.0, dn=0.0, **size):
    """A market scenery item as geodata/market-2026.json has it, facing north."""
    lon, lat = _to_wgs.transform(E0 + de, N0 + dn)
    return {"kind": kind, "lon": lon, "lat": lat, "heading_deg": 0, **size}


def fence(kind, height_m=2.0):
    """A fence running 10 m west to east through the Pole."""
    line = [list(_to_wgs.transform(E0 + de, N0)) for de in (-5, 5)]
    return {"kind": kind, "height_m": height_m, "lines": [line]}


def market_engine(items=(), fences=()):
    obstacles = market_obstacles({"scenery": list(items), "fences": list(fences)})
    return Engine(SOUTH_WIND, poles=[Pole("POLE_01", E0, N0)], scenery=obstacles)


def map_chill(engine, de, dn):
    assert engine.cold_map is not None
    return engine.cold_map.wind_chill_c(E0 + de, N0 + dn, SOUTH_WIND)


def test_a_market_sauna_shelters_its_lee_like_a_stall():
    engine = market_engine([scenery("sauna", width_m=4, depth_m=3, height_m=2.5)])
    assert map_chill(engine, 0, 5) > AMBIENT_CHILL
    assert map_chill(engine, 0, -5) == AMBIENT_CHILL  # upwind


def test_scenery_and_fences_the_wind_goes_through_shelter_nothing():
    assert market_obstacles({"scenery": [scenery("gate", width_m=4, height_m=4)], "fences": [fence("picket")]}) == []
    engine = market_engine([scenery("gate", width_m=4, height_m=4)], [fence("picket")])
    assert map_chill(engine, 0, 5) == AMBIENT_CHILL


def test_a_covered_fence_shelters_its_lee():
    assert map_chill(market_engine(fences=[fence("printed")]), 0, 5) > AMBIENT_CHILL


@pytest.mark.parametrize("kind", ["carousel", "light_tree"])
def test_a_see_through_attraction_shelters_less_than_a_solid_one_of_its_size(kind):
    size = {"width_m": 6, "height_m": 4.4}
    see_through = market_engine([scenery(kind, **size)])
    solid = market_engine([scenery("ball", **size)])
    assert map_chill(solid, 0, 15) > map_chill(see_through, 0, 15)


def test_every_scenery_kind_on_the_market_is_known_to_the_cold_map():
    market = json.loads(MARKET_FILE.read_text(encoding="utf-8"))
    see_through = {"gate"}
    assert {s["kind"] for s in market["scenery"]} <= set(SCENERY_SHELTER) | see_through
    assert load_market_scenery()  # and the real file loads


def test_a_building_height_on_the_map_replaces_the_default(tmp_path):
    ring = [[list(_to_wgs.transform(E0 + de, N0 + dn)) for de, dn in ((-2, -1), (2, -1), (2, 1), (-2, 1), (-2, -1))]]
    features = [
        {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": ring}, "properties": props}
        for props in ({"height_m": 1.5}, {})
    ]
    path = tmp_path / "buildings.geojson"
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}), encoding="utf-8")
    shelter, house = load_buildings(path)
    assert (shelter.height_m, house.height_m) == (1.5, None)
    # 20 m downwind: past a 1.5 m tall shelter's reach (15 m), inside an 18 m building's (180 m)
    assert map_chill(Engine(SOUTH_WIND, poles=[Pole("POLE_01", E0, N0)], buildings=[shelter]), 0, 20) == AMBIENT_CHILL
    assert map_chill(Engine(SOUTH_WIND, poles=[Pole("POLE_01", E0, N0)], buildings=[house]), 0, 20) > AMBIENT_CHILL
