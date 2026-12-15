"""Ambient Weather through the HTTP app: what the demo presenter sets is what LiveState reports."""

import pytest
from fastapi.testclient import TestClient

from yovahti.app import app
from yovahti.weather import FIXED_WEATHER

DEFAULT = (FIXED_WEATHER.temp_c, FIXED_WEATHER.wind_ms, FIXED_WEATHER.wind_dir_deg)


def live_state(client):
    with client.websocket_connect("/ws/live") as ws:
        return ws.receive_json()


def weather_of(state):
    return state["ambient_temp_c"], state["wind_ms"], state["wind_dir_deg"]


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("YOVAHTI_WEATHER_MODE", raising=False)  # unset means fixed
    with TestClient(app) as c:
        yield c


def test_starts_with_fixed_default_weather(client):
    state = live_state(client)
    assert weather_of(state) == DEFAULT
    assert state["weather_mode"] == "fixed" and state["weather_observed_at"] is None


def test_custom_fixed_weather_shows_in_live_state(client):
    body = {"mode": "fixed", "temp_c": -22.5, "wind_ms": 9.0, "wind_dir_deg": 310}
    assert client.post("/api/demo/weather", json=body).status_code == 200
    state = live_state(client)
    assert weather_of(state) == (-22.5, 9.0, 310)
    assert state["weather_mode"] == "fixed" and state["weather_observed_at"] is None


def test_omitted_values_take_the_default_cold(client):
    client.post("/api/demo/weather", json={"mode": "fixed", "temp_c": -5})
    assert weather_of(live_state(client)) == (-5, 6.4, 200)


@pytest.mark.parametrize(
    "bad",
    [
        {"wind_ms": -1},
        {"wind_dir_deg": 360},
        {"wind_dir_deg": -1},
        {"temp_c": -200},
        {"temp_c": "cold"},
    ],
)
def test_invalid_values_are_rejected_and_change_nothing(client, bad):
    client.post("/api/demo/weather", json={"mode": "fixed", "temp_c": -22.5, "wind_ms": 9.0, "wind_dir_deg": 310})
    assert client.post("/api/demo/weather", json={"mode": "fixed", **bad}).status_code == 422
    assert weather_of(live_state(client)) == (-22.5, 9.0, 310)


def test_live_mode_is_reserved_and_changes_nothing(client):
    assert client.post("/api/demo/weather", json={"mode": "live"}).status_code == 501
    assert live_state(client)["weather_mode"] == "fixed"


def test_demo_reset_restores_the_startup_weather(client):
    client.post("/api/demo/weather", json={"mode": "fixed", "temp_c": -2, "wind_ms": 1, "wind_dir_deg": 10})
    assert client.post("/api/demo/reset").status_code == 200
    state = live_state(client)
    assert weather_of(state) == DEFAULT and state["weather_mode"] == "fixed"


def test_unknown_startup_mode_stops_the_server(monkeypatch):
    monkeypatch.setenv("YOVAHTI_WEATHER_MODE", "balmy")
    with pytest.raises(ValueError, match="YOVAHTI_WEATHER_MODE"), TestClient(app):
        pass


def test_startup_mode_fixed_is_accepted(monkeypatch):
    monkeypatch.setenv("YOVAHTI_WEATHER_MODE", "fixed")
    with TestClient(app) as c:
        assert weather_of(live_state(c)) == DEFAULT
