"""Ambient Weather through the HTTP app: what the demo presenter sets is what LiveState reports."""

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from yovahti import app as app_module
from yovahti.app import app
from yovahti.weather import FIXED_WEATHER

DEFAULT = (FIXED_WEATHER.temp_c, FIXED_WEATHER.wind_ms, FIXED_WEATHER.wind_dir_deg)


def live_state(client):
    with client.websocket_connect("/ws/live") as ws:
        return ws.receive_json()


def weather_of(state):
    return state["ambient_temp_c"], state["wind_ms"], state["wind_dir_deg"]


NORMAL_FMI = (Path(__file__).parent / "fmi" / "normal.xml").read_text()
FMI_READING = (-0.1, 5.0, 211.0)  # the latest complete step in normal.xml, 23:40Z


class FakeFmi:
    """Stands in for the FMI request: counts calls, and replies with `reply` or raises if it is an exception."""

    def __init__(self):
        self.reply: str | Exception = NORMAL_FMI
        self.calls = 0

    def __call__(self) -> str:
        self.calls += 1
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


@pytest.fixture
def fmi(monkeypatch):
    fake = FakeFmi()
    monkeypatch.setattr("yovahti.app.fetch_fmi", fake)
    monkeypatch.setattr("yovahti.app.last_live", None)  # no reading carried over from another test
    return fake


@pytest.fixture
def client(monkeypatch, fmi):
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


def test_live_mode_puts_the_fmi_reading_in_live_state(client):
    assert client.post("/api/demo/weather", json={"mode": "live"}).status_code == 200
    state = live_state(client)
    assert weather_of(state) == FMI_READING
    assert state["weather_mode"] == "live" and state["weather_observed_at"] == "2026-12-15T23:40:00Z"


@pytest.mark.parametrize("bad_reply", [OSError("FMI is down"), "", "<html>503</html>"])
def test_a_failed_poll_keeps_the_last_valid_reading(client, fmi, bad_reply):
    client.post("/api/demo/weather", json={"mode": "live"})
    fmi.reply = bad_reply
    client.post("/api/demo/weather", json={"mode": "live"})  # polls again, now failing
    assert fmi.calls == 2
    state = live_state(client)
    assert weather_of(state) == FMI_READING and state["weather_observed_at"] == "2026-12-15T23:40:00Z"


def test_values_with_live_mode_are_rejected(client):
    assert client.post("/api/demo/weather", json={"mode": "live", "temp_c": -5}).status_code == 422
    assert live_state(client)["weather_mode"] == "fixed"


def test_fixed_mode_stops_polling_and_live_resumes_it(client, fmi, monkeypatch):
    monkeypatch.setattr("yovahti.app.POLL_S", 0.01)
    client.post("/api/demo/weather", json={"mode": "live"})
    time.sleep(0.2)
    assert fmi.calls > 2
    client.post("/api/demo/weather", json={"mode": "fixed"})
    stopped_at = fmi.calls
    time.sleep(0.2)
    assert fmi.calls == stopped_at
    assert live_state(client)["weather_mode"] == "fixed"
    client.post("/api/demo/weather", json={"mode": "live"})
    time.sleep(0.2)
    assert fmi.calls > stopped_at + 2


def test_fixed_mode_never_asks_fmi(client, fmi):
    client.post("/api/demo/weather", json={"mode": "fixed", "temp_c": -3})
    client.post("/api/demo/reset")
    live_state(client)
    assert fmi.calls == 0


def test_demo_reset_restores_a_live_startup_mode(monkeypatch, fmi):
    monkeypatch.setenv("YOVAHTI_WEATHER_MODE", "live")
    with TestClient(app) as c:
        assert live_state(c)["weather_mode"] == "live"
        c.post("/api/demo/weather", json={"mode": "fixed", "temp_c": -2})
        c.post("/api/demo/reset")
        state = live_state(c)
        assert weather_of(state) == FMI_READING and state["weather_mode"] == "live"


def test_the_background_poll_keeps_the_last_reading_when_fmi_fails(client, fmi, monkeypatch):
    monkeypatch.setattr("yovahti.app.POLL_S", 0.01)
    client.post("/api/demo/weather", json={"mode": "live"})
    fmi.reply = OSError("FMI is down")
    calls = fmi.calls
    time.sleep(0.2)
    assert fmi.calls > calls
    state = live_state(client)
    assert weather_of(state) == FMI_READING and state["weather_mode"] == "live"


FORECAST_HOURS = [
    "2026-12-16T08:00:00+00:00",
    "2026-12-16T09:00:00+00:00",
    "2026-12-16T10:00:00+00:00",
    "2026-12-16T11:00:00+00:00",
]  # the hours in forecast_normal.xml


def forecast_hours():
    return [step.time.isoformat() for step in app_module.last_forecast]


def test_live_mode_fetches_the_forecast(client, fmi_forecast):
    client.post("/api/demo/weather", json={"mode": "live"})
    assert fmi_forecast.calls == 1
    assert forecast_hours() == FORECAST_HOURS


def test_fixed_mode_never_asks_for_the_forecast(client, fmi_forecast):
    client.post("/api/demo/weather", json={"mode": "fixed", "temp_c": -3})
    client.post("/api/demo/reset")
    assert fmi_forecast.calls == 0 and app_module.last_forecast == []


@pytest.mark.parametrize("bad_reply", [OSError("FMI is down"), "", "<html>503</html>", NORMAL_FMI])
def test_a_failed_forecast_fetch_keeps_the_last_forecast(client, fmi_forecast, bad_reply):
    client.post("/api/demo/weather", json={"mode": "live"})
    fmi_forecast.reply = bad_reply
    client.post("/api/demo/weather", json={"mode": "live"})  # fetches again, now failing
    assert fmi_forecast.calls == 2
    assert forecast_hours() == FORECAST_HOURS


def test_the_forecast_is_fetched_every_forecast_poll_and_stops_in_fixed_mode(client, fmi_forecast, monkeypatch):
    monkeypatch.setattr("yovahti.app.FORECAST_POLL_S", 0.01)
    client.post("/api/demo/weather", json={"mode": "live"})
    time.sleep(0.2)
    assert fmi_forecast.calls > 2
    client.post("/api/demo/weather", json={"mode": "fixed"})
    stopped_at = fmi_forecast.calls
    time.sleep(0.2)
    assert fmi_forecast.calls == stopped_at
    assert forecast_hours() == FORECAST_HOURS  # kept through the mode change


def test_the_forecast_poll_is_slower_than_the_observation_poll(client, fmi, fmi_forecast, monkeypatch):
    monkeypatch.setattr("yovahti.app.POLL_S", 0.01)
    client.post("/api/demo/weather", json={"mode": "live"})
    time.sleep(0.2)
    assert fmi.calls > 2 and fmi_forecast.calls == 1
