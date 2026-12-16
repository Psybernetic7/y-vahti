"""Placed Sensor Units and stalls: the layout endpoints, and what the simulator sees with them."""

import json
import math
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pyproj import Transformer

from yovahti.app import app
from yovahti.contracts import Posture, ScenarioName, SensorUnit, SiteLayout
from yovahti.export_schemas import SCHEMAS_DIR
from yovahti.layout import MARKET_FILE, load_layout
from yovahti.poles import load_poles, nearest_pole
from yovahti.scenarios import Actor, ScenarioSource

T0 = datetime(2025, 12, 13, 1, 0, tzinfo=UTC)
_to_wgs = Transformer.from_crs(3067, 4326, always_xy=True)
POLES = load_poles()
POLE = next(p for p in POLES if p.pole_id == "POLE_32")
EXAMPLE = json.loads((SCHEMAS_DIR / "examples" / "site-layout.json").read_text(encoding="utf-8"))
MARKET_LAYOUT = SiteLayout(stalls=json.loads(MARKET_FILE.read_text(encoding="utf-8"))["stalls"]).model_dump(mode="json")
_to_tm = Transformer.from_crs(4326, 3067, always_xy=True)


class NoJitter:
    def gauss(self, mu, sigma):
        return 0.0


def unit(unit_id="UNIT_01", mount_id=POLE.pole_id, e=POLE.e, n=POLE.n, **kw):
    lon, lat = _to_wgs.transform(e, n)
    return SensorUnit(**{"unit_id": unit_id, "mount_id": mount_id, "lon": lon, "lat": lat, "heading_deg": 90, **kw})


def events(units, bearing, distance):
    """What is reported for one body standing at a compass bearing and distance from POLE."""
    lon, lat = _to_wgs.transform(POLE.e, POLE.n)
    north = math.cos(math.radians(bearing)) * distance / 111_320
    east = math.sin(math.radians(bearing)) * distance / (111_320 * math.cos(math.radians(lat)))
    e, n = _to_wgs.transform(lon + east, lat + north, direction="INVERSE")
    source = ScenarioSource(POLES)
    source.layout = SiteLayout(sensor_units=units)
    source.actors["test_body"] = Actor("test_body", lambda t: (e, n, Posture.STANDING, 0.4, 15.0), T0, NoJitter())
    return [ev for _, ev in source.events_until(T0 + timedelta(seconds=1))]


def test_no_units_means_the_nearest_pole_within_25_m_as_before():
    source = ScenarioSource(POLES)
    source.start(ScenarioName.COLLAPSE, T0)
    for _ in range(60):
        t = source._cursor + timedelta(seconds=1) if source._cursor else T0
        for _, ev in source.events_until(t):
            (d,) = ev.detections
            e, n = _to_wgs.transform(d.lon, d.lat, direction="INVERSE")
            assert ev.pole_id == nearest_pole(POLES, e, n, 25.0).pole_id
            assert d.sensor_track_id.startswith(f"{ev.pole_id}:")
    assert events([], bearing=270, distance=5)  # any direction


@pytest.mark.parametrize(
    ("bearing", "distance", "seen"),
    [(90, 5, True), (149, 5, True), (31, 5, True), (151, 5, False), (29, 5, False), (270, 5, False), (90, 7, False)],
)
def test_a_body_is_seen_only_inside_a_units_range_and_cone(bearing, distance, seen):
    assert bool(events([unit()], bearing, distance)) is seen


def test_cone_works_across_north():
    north = unit(heading_deg=350)
    assert events([north], 45, 5) and events([north], 295, 5)
    assert not events([north], 55, 5) and not events([north], 285, 5)


def test_sensor_track_ids_are_specific_to_the_unit():
    (a,) = events([unit("UNIT_A"), unit("UNIT_B", heading_deg=270)], 90, 5)
    (b,) = events([unit("UNIT_A"), unit("UNIT_B", heading_deg=270)], 270, 5)
    assert a.pole_id == b.pole_id == POLE.pole_id
    assert a.detections[0].sensor_track_id.startswith("UNIT_A:")
    assert b.detections[0].sensor_track_id.startswith("UNIT_B:")


def test_a_unit_can_hang_on_a_market_gate_or_fence(layout_file):
    with TestClient(app) as client:
        for mount_id in ("GATE_01", "FENCE_01"):
            layout = {"sensor_units": [unit(mount_id=mount_id).model_dump(mode="json")]}
            assert client.put("/api/layout", json=layout).status_code == 200
    (ev,) = events([unit(mount_id="GATE_01", e=POLE.e + 1, n=POLE.n)], 90, 5)
    assert ev.pole_id == POLE.pole_id


def test_a_stall_mounted_unit_reports_through_the_nearest_pole():
    (ev,) = events([unit(mount_id="STALL_01", e=POLE.e + 1, n=POLE.n)], 90, 5)
    assert ev.pole_id == POLE.pole_id


def test_layout_round_trip_survives_a_restart(layout_file):
    with TestClient(app) as client:
        assert client.get("/api/layout").json() == MARKET_LAYOUT
        saved = client.put("/api/layout", json=EXAMPLE)
        assert saved.status_code == 200
        assert saved.json() == client.get("/api/layout").json() == SiteLayout(**EXAMPLE).model_dump(mode="json")
    assert [p.name for p in layout_file.parent.iterdir()] == ["layout.json"]  # no temporary file left
    with TestClient(app) as client:
        assert client.get("/api/layout").json() == saved.json()
        assert client.put("/api/layout", json={}).json() == {"stalls": [], "sensor_units": []}


def test_bad_layouts_are_rejected_and_change_nothing(layout_file):
    (stall,), (on_pole, on_stall) = EXAMPLE["stalls"], EXAMPLE["sensor_units"]
    bad = [
        {"stalls": [stall, stall]},
        {"stalls": [{**stall, "stall_id": "POLE_04"}]},  # a mount_id would be ambiguous
        {"sensor_units": [on_pole, on_pole]},
        {"sensor_units": [{**on_pole, "mount_id": "POLE_99"}]},
        {"sensor_units": [{**on_pole, "mount_id": "GATE_99"}]},
        {"stalls": [{**stall, "stall_id": "GATE_01"}]},
        {"sensor_units": [on_stall]},  # its stall is not in this layout
        {"sensor_units": [{**on_pole, "fov_deg": 400}]},
        {"stalls": [{**stall, "colour": "red"}]},
    ]
    with TestClient(app) as client:
        before = client.put("/api/layout", json={"sensor_units": [on_pole]}).json()
        for layout in bad:
            assert client.put("/api/layout", json=layout).status_code == 422, layout
        assert client.get("/api/layout").json() == before
    assert load_layout(layout_file, POLES).model_dump(mode="json") == before


@pytest.mark.parametrize("content", [b"", b"{not json", b"\xff\xfe", b'{"stalls": 3}'])
def test_a_corrupt_file_does_not_stop_the_backend(layout_file, content):
    layout_file.parent.mkdir()
    layout_file.write_bytes(content)
    with TestClient(app) as client:
        assert client.get("/api/layout").json() == MARKET_LAYOUT


def test_without_a_saved_layout_the_market_stalls_shelter_the_cold_map(layout_file):
    """The backend must not wait for the viewer to send the stalls, or the Cold Map has no stall shelter."""
    assert not layout_file.exists()
    stall = MARKET_LAYOUT["stalls"][0]
    e, n = _to_tm.transform(stall["lon"], stall["lat"])
    with TestClient(app) as client:
        assert client.get("/api/layout").json() == MARKET_LAYOUT
        grid = client.get("/api/cold-map").json()
    col = int((e - grid["origin_e_m"]) // grid["cell_size_m"])
    row = int((n - grid["origin_n_m"]) // grid["cell_size_m"])
    assert grid["wind_chill_c"][row * grid["cols"] + col] is None  # inside the stall
