"""The Cold Map forecast as the viewer reads it: GET /api/cold-map/forecast and GET /api/cold-map?at=."""

from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from yovahti import forecast as fc
from yovahti.app import app, engine
from yovahti.clock import ScaledClock
from yovahti.forecast import Zone
from yovahti.poles import load_poles

POLE = load_poles()[0]
NORMAL_FMI = (Path(__file__).parent / "fmi" / "normal.xml").read_text()  # observed 2026-12-15 23:40Z
NOW = datetime(2026, 12, 16, 8, 10, tzinfo=UTC)  # forecast_normal.xml runs 08:00 to 11:00Z
HOURS = ["2026-12-16T08:00:00Z", "2026-12-16T09:00:00Z", "2026-12-16T10:00:00Z", "2026-12-16T11:00:00Z"]
TEST_ZONE = Zone(
    "zone_test",
    "Around the first Pole",
    [[(POLE.e - 5, POLE.n - 5), (POLE.e + 5, POLE.n - 5), (POLE.e + 5, POLE.n + 5)]],
)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("YOVAHTI_WEATHER_MODE", raising=False)
    monkeypatch.setattr("yovahti.app.fetch_fmi", lambda: NORMAL_FMI)
    monkeypatch.setattr("yovahti.app.last_live", None)
    monkeypatch.setattr("yovahti.app.clock", ScaledClock(start=NOW))
    monkeypatch.setattr(engine, "zones", [TEST_ZONE])  # the shelter cache takes them when the layout loads
    with TestClient(app) as c:
        yield c


def go_live(client):
    assert client.post("/api/demo/weather", json={"mode": "live"}).status_code == 200


def test_fixed_weather_has_no_forecast(client):
    for path in ("/api/cold-map/forecast", "/api/cold-map?at=2026-12-16T09:00:00Z"):
        response = client.get(path)
        assert response.status_code == 404 and "live weather mode" in response.json()["detail"]


def test_live_weather_without_a_fetched_forecast_has_none(client, fmi_forecast):
    fmi_forecast.reply = OSError("FMI is down")
    go_live(client)
    assert client.get("/api/cold-map/forecast").status_code == 404


def test_live_weather_gives_the_forecast_from_the_hour_nearest_now(client):
    go_live(client)
    body = client.get("/api/cold-map/forecast").json()
    assert [h["time"] for h in body["hours"]] == HOURS
    assert body["computed_at"].startswith("2026-12-16T08:10")
    assert body["seam_c"] is None  # the live reading is from the night before
    assert body["hours"][0]["weather"] == {
        "temp_c": round(0.18 + fc.TEMP_OFFSET_C, 1),
        "wind_ms": 4.0,
        "wind_dir_deg": 199.0,
    }
    assert body["assumptions"]["confirmed"] is False and body["fetched_at"] is not None
    assert [z["zone_id"] for z in body["zones"]] == ["zone_test"] and len(body["zones"][0]["hours"]) == 4


@pytest.mark.parametrize(("hours", "status", "count"), [(2, 200, 2), (72, 200, 4), (0, 422, None), (73, 422, None)])
def test_hours_asks_for_that_many_hours_up_to_72(client, hours, status, count):
    go_live(client)
    response = client.get(f"/api/cold-map/forecast?hours={hours}")
    assert response.status_code == status
    if count is not None:
        assert len(response.json()["hours"]) == count


def test_at_gives_the_cold_map_of_that_forecast_hour_and_the_live_one_is_unchanged(client):
    go_live(client)
    live_before = client.get("/api/cold-map").json()
    grid = client.get("/api/cold-map?at=2026-12-16T09:10:00Z").json()
    assert grid["weather"] == {"temp_c": round(0.28 + fc.TEMP_OFFSET_C, 1), "wind_ms": 4.1, "wind_dir_deg": 194.0}
    assert (grid["rows"], grid["cols"], grid["origin_e_m"]) == (
        live_before["rows"],
        live_before["cols"],
        live_before["origin_e_m"],
    )
    assert len(grid["wind_chill_c"]) == grid["rows"] * grid["cols"]
    assert client.get("/api/cold-map").json() == live_before


@pytest.mark.parametrize(
    ("at", "status"), [("2026-12-16T12:00:00Z", 404), ("2026-12-16T05:00:00Z", 404), ("2026-12-16T09:00:00", 422)]
)
def test_at_outside_the_forecast_or_without_a_time_zone_is_refused(client, at, status):
    go_live(client)
    assert client.get(f"/api/cold-map?at={at}").status_code == status
