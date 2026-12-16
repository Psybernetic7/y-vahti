"""The Cold Map as the viewer reads it: GET /api/cold-map through the HTTP app."""

from fastapi.testclient import TestClient
from pyproj import Transformer

from yovahti.app import app
from yovahti.poles import load_poles
from yovahti.weather import FIXED_WEATHER, wind_chill_c

_to_wgs = Transformer.from_crs(3067, 4326, always_xy=True)
POLE = load_poles()[0]  # a spot on the open square


def live_state(client):
    with client.websocket_connect("/ws/live") as ws:
        return ws.receive_json()


def stall_at(e, n, stall_id="STALL_01"):
    lon, lat = _to_wgs.transform(e, n)
    return dict(stall_id=stall_id, lon=lon, lat=lat, heading_deg=0, width_m=4, depth_m=3, height_m=2.5)


def cell_at(grid, e, n):
    """The value in the grid cell holding the EPSG:3067 point (e, n), found the way a viewer would."""
    col = int((e - grid["origin_e_m"]) // grid["cell_size_m"])
    row = int((n - grid["origin_n_m"]) // grid["cell_size_m"])
    assert 0 <= row < grid["rows"] and 0 <= col < grid["cols"], "point is outside the grid"
    return grid["wind_chill_c"][row * grid["cols"] + col]


def test_the_grid_has_rows_times_columns_values_and_the_version_of_the_live_state():
    with TestClient(app) as client:
        response = client.get("/api/cold-map")
        assert response.status_code == 200
        grid = response.json()
        assert len(grid["wind_chill_c"]) == grid["rows"] * grid["cols"]
        assert grid["version"] == live_state(client)["cold_map_version"]


def test_cells_inside_a_stall_are_null_and_those_outside_have_a_wind_chill():
    with TestClient(app) as client:
        before = client.get("/api/cold-map").json()
        assert isinstance(cell_at(before, POLE.e, POLE.n), float)  # open ground to begin with
        layout = {"stalls": [stall_at(POLE.e, POLE.n)], "sensor_units": []}
        assert client.put("/api/layout", json=layout).status_code == 200
        after = client.get("/api/cold-map").json()
        assert cell_at(after, POLE.e, POLE.n) is None
        assert isinstance(cell_at(after, POLE.e + 6, POLE.n), float)  # 6 m from the 4 m wide stall's centre


def test_saving_a_layout_changes_the_version_the_endpoint_returns():
    with TestClient(app) as client:
        before = client.get("/api/cold-map").json()
        layout = {"stalls": [stall_at(POLE.e, POLE.n)], "sensor_units": []}
        assert client.put("/api/layout", json=layout).status_code == 200
        after = client.get("/api/cold-map").json()
        assert after["version"] != before["version"]
        assert after["version"] == live_state(client)["cold_map_version"]


def test_changing_the_ambient_weather_changes_the_version_and_the_values():
    cold = {"temp_c": -22.5, "wind_ms": 9.0, "wind_dir_deg": 310}
    with TestClient(app) as client:
        before = client.get("/api/cold-map").json()
        assert client.post("/api/demo/weather", json={"mode": "fixed", **cold}).status_code == 200
        after = client.get("/api/cold-map").json()
        assert after["version"] != before["version"]
        assert after["version"] == live_state(client)["cold_map_version"]
        assert after["weather"] == cold
        assert after["wind_chill_c"] != before["wind_chill_c"]
        # Shelter only ever cuts the wind, so the coldest cell is a fully exposed one: the Ambient wind chill
        assert min(v for v in after["wind_chill_c"] if v is not None) == round(wind_chill_c(-22.5, 9.0), 1)


def test_the_ambient_weather_reported_is_the_start_up_one_until_it_is_changed(monkeypatch):
    monkeypatch.delenv("YOVAHTI_WEATHER_MODE", raising=False)
    with TestClient(app) as client:
        assert client.get("/api/cold-map").json()["weather"] == {
            "temp_c": FIXED_WEATHER.temp_c,
            "wind_ms": FIXED_WEATHER.wind_ms,
            "wind_dir_deg": FIXED_WEATHER.wind_dir_deg,
        }


def test_the_grid_covers_every_pole_with_30_m_to_spare():
    poles = load_poles()
    with TestClient(app) as client:
        grid = client.get("/api/cold-map").json()
    assert grid["crs"] == "EPSG:3067" and grid["cell_size_m"] == 1.0
    east_end = grid["origin_e_m"] + grid["cols"] * grid["cell_size_m"]
    north_end = grid["origin_n_m"] + grid["rows"] * grid["cell_size_m"]
    assert grid["origin_e_m"] <= min(p.e for p in poles) - 30 and east_end >= max(p.e for p in poles) + 30
    assert grid["origin_n_m"] <= min(p.n for p in poles) - 30 and north_end >= max(p.n for p in poles) + 30


def test_cells_inside_a_stall_stay_null_when_it_is_too_warm_for_a_wind_chill():
    with TestClient(app) as client:
        client.put("/api/layout", json={"stalls": [stall_at(POLE.e, POLE.n)], "sensor_units": []})
        warm = {"mode": "fixed", "temp_c": 15, "wind_ms": 5, "wind_dir_deg": 200}
        assert client.post("/api/demo/weather", json=warm).status_code == 200
        grid = client.get("/api/cold-map").json()
        assert cell_at(grid, POLE.e, POLE.n) is None
        assert cell_at(grid, POLE.e + 6, POLE.n) == 15.0  # no wind chill above 10 °C: just the air temperature
