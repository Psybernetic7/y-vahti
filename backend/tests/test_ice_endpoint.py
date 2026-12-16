"""The ice banner and the cold-snap demo through the HTTP app: GET /api/ice and POST /api/demo/cold-snap."""

import time
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from yovahti import app as app_module
from yovahti.app import app
from yovahti.clock import ScaledClock

NORMAL_FMI = (Path(__file__).parent / "fmi" / "normal.xml").read_text()
NOW = datetime(2026, 12, 16, 11, tzinfo=UTC)  # inside the saved FMI warning, Wed 12:00 to Thu 21:00 local


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("YOVAHTI_WEATHER_MODE", raising=False)
    monkeypatch.setattr("yovahti.app.fetch_fmi", lambda: NORMAL_FMI)
    monkeypatch.setattr("yovahti.app.last_live", None)
    monkeypatch.setattr("yovahti.app.clock", ScaledClock(start=NOW))
    with TestClient(app) as c:
        yield c
        c.post("/api/demo/reset")  # no cold snap or hold carried into the next test


def live_state(client):
    with client.websocket_connect("/ws/live") as ws:
        return ws.receive_json()


def wait_for_ice_sources():
    for _ in range(100):
        if app_module.last_warnings is not None and app_module.last_road is not None:
            return
        time.sleep(0.02)
    raise AssertionError("the ice sources were never read")


def test_in_demo_weather_nothing_is_read_and_every_source_is_unknown(client, ice_sources):
    banner = client.get("/api/ice").json()
    assert banner["active"] is False
    assert [s["state"] for s in banner["sources"]] == ["unknown", "unknown", "unknown"]
    assert ice_sources["cap"].calls == ice_sources["road"].calls == 0


def test_live_weather_reads_both_sources_and_the_warning_and_the_wet_road_raise_the_banner(client):
    client.post("/api/demo/weather", json={"mode": "live"})
    wait_for_ice_sources()
    banner = client.get("/api/ice").json()
    assert banner["active"] is True
    assert banner["reasons"] == [
        "FMI pedestrian warning for Pirkanmaa until Thu 21:00",
        "Wet road surface at Rautaharkko at −0.6 °C",
    ]
    assert [s["state"] for s in banner["sources"]] == ["active", "active", "clear"]
    assert banner["sources"][1]["values"]["water_mm"] == 0.33


def test_a_failed_read_keeps_the_last_good_one(client, ice_sources):
    client.post("/api/demo/weather", json={"mode": "live"})
    wait_for_ice_sources()
    ice_sources["road"].reply = OSError("Digitraffic is down")
    ice_sources["cap"].reply = "<html>503</html>"
    client.post("/api/demo/weather", json={"mode": "live"})  # reads again, now failing
    time.sleep(0.2)
    assert ice_sources["road"].calls == ice_sources["cap"].calls == 2
    assert client.get("/api/ice").json()["active"] is True


def test_the_cold_snap_runs_in_demo_weather_and_reset_ends_it(client):
    assert client.get("/api/cold-map/forecast").status_code == 404
    assert client.post("/api/demo/cold-snap").status_code == 202
    assert live_state(client)["forecast_scenario"] is True
    body = client.get("/api/cold-map/forecast?hours=13").json()
    assert body["scenario"] is True and "not a real forecast" in body["source"]
    assert body["hours"][0]["time"].startswith("2026-12-16T11:00")
    assert any(h["flagged"] for h in body["hours"])
    assert client.get("/api/cold-map?at=2026-12-16T20:00:00Z").status_code == 200
    ice = client.get("/api/ice").json()
    assert ice["active"] is True and ice["sources"][2]["values"] == {"refreeze_at": "Wed 15:00"}
    client.post("/api/demo/reset")
    assert client.get("/api/cold-map/forecast").status_code == 404
    assert live_state(client)["forecast_scenario"] is False
    assert client.get("/api/ice").json()["active"] is False
