"""The ice banner and the cold-snap demo through the HTTP app: GET /api/ice and POST /api/demo/cold-snap."""

import asyncio
import time
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from yovahti import app as app_module
from yovahti.app import app
from yovahti.clock import ScaledClock
from yovahti.weather import FIXED_WEATHER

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
    assert banner["level"] == "none" and banner["reasons"] == []
    assert [s["state"] for s in banner["sources"]] == ["unknown", "unknown", "unknown"]
    assert ice_sources["cap"].calls == ice_sources["road"].calls == 0


def test_live_weather_reads_both_sources_and_the_warning_and_the_wet_salted_road_are_only_a_regional_notice(client):
    client.post("/api/demo/weather", json={"mode": "live"})
    wait_for_ice_sources()
    banner = client.get("/api/ice").json()
    assert banner["level"] == "regional"
    assert banner["reasons"] == [
        {"level": "regional", "text": "FMI pedestrian warning for Pirkanmaa until Thu 21:00"},
        {"level": "regional", "text": "Wet salted road at Rautaharkko at −0.6 °C, no ice seen"},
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
    assert client.get("/api/ice").json()["level"] == "regional"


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
    assert ice["level"] == "local" and ice["sources"][2]["values"] == {"refreeze_at": "Wed 15:00"}
    client.post("/api/demo/reset")
    assert client.get("/api/cold-map/forecast").status_code == 404
    assert live_state(client)["forecast_scenario"] is False
    assert client.get("/api/ice").json()["level"] == "none"


def test_the_cold_snap_drives_the_ambient_weather_so_the_header_now_and_the_first_forecast_hour_agree(client):
    assert live_state(client)["ambient_temp_c"] == FIXED_WEATHER.temp_c
    client.post("/api/demo/cold-snap")
    state = live_state(client)
    first = client.get("/api/cold-map/forecast").json()["hours"][0]["weather"]
    now = client.get("/api/cold-map").json()["weather"]  # the slider's "Now": the live Cold Map
    header = {"temp_c": state["ambient_temp_c"], "wind_ms": state["wind_ms"], "wind_dir_deg": state["wind_dir_deg"]}
    assert header == now == first == {"temp_c": 1.5, "wind_ms": 4.0, "wind_dir_deg": 180.0}
    assert state["weather_mode"] == "fixed" and state["weather_observed_at"] is None


def test_the_cold_snap_weather_follows_the_demo_clock(client, monkeypatch):
    client.post("/api/demo/cold-snap")
    clock = ScaledClock(start=datetime(2026, 12, 16, 17, 20, tzinfo=UTC))  # 6 h 20 min into the scenario
    monkeypatch.setattr("yovahti.app.clock", clock)
    state = live_state(client)
    # A third of the way from hour 6 (-8.3 °C, 6.3 m/s, 221°) to hour 7 (-10.2 °C, 6.7 m/s, 229°)
    assert (state["ambient_temp_c"], state["wind_ms"], state["wind_dir_deg"]) == (-8.9, 6.4, 224.0)
    hours = client.get("/api/cold-map/forecast").json()["hours"]
    assert hours[0]["time"].startswith("2026-12-16T17:00")  # the scenario hour nearest now, as with FMI's


def test_switching_the_weather_mode_ends_the_cold_snap(client):
    client.post("/api/demo/cold-snap")
    assert live_state(client)["forecast_scenario"] is True
    client.post("/api/demo/weather", json={"mode": "fixed", "temp_c": -5.0})
    state = live_state(client)
    assert state["forecast_scenario"] is False and state["ambient_temp_c"] == -5.0


def test_reset_ends_the_cold_snap_and_brings_back_the_demo_weather(client):
    client.post("/api/demo/cold-snap")
    assert live_state(client)["ambient_temp_c"] == 1.5
    client.post("/api/demo/reset")
    state = live_state(client)
    assert state["forecast_scenario"] is False and state["ambient_temp_c"] == FIXED_WEATHER.temp_c


def test_in_live_weather_fmi_readings_wait_while_the_cold_snap_runs(client):
    client.post("/api/demo/weather", json={"mode": "live"})
    observed = live_state(client)["ambient_temp_c"]
    client.post("/api/demo/cold-snap")
    asyncio.run(app_module.poll_fmi())  # a reading arrives during the scenario
    state = live_state(client)
    assert state["ambient_temp_c"] == 1.5 and state["weather_mode"] == "live" and state["weather_observed_at"] is None
    assert app_module.last_live is not None and app_module.last_live[0].temp_c == observed  # kept for later
