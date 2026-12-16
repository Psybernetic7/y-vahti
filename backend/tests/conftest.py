from pathlib import Path

import pytest

FORECAST_FMI = (Path(__file__).parent / "fmi" / "forecast_normal.xml").read_text()


@pytest.fixture(autouse=True)
def layout_file(tmp_path, monkeypatch):
    """Keep tests away from the real data/layout.json."""
    path = tmp_path / "data" / "layout.json"
    monkeypatch.setattr("yovahti.app.LAYOUT_FILE", path)
    return path


@pytest.fixture(autouse=True)
def fast_ticks(monkeypatch):
    """Broadcast LiveState every 50 ms, not every real second, so TestClient tests don't wait on the wall clock."""
    monkeypatch.setattr("yovahti.app.TICK_WALL_S", 0.05)


class FakeFmiForecast:
    """Stands in for the FMI forecast request: counts calls, replies with `reply`, or raises it if an exception."""

    def __init__(self):
        self.reply: str | Exception = FORECAST_FMI
        self.calls = 0

    def __call__(self) -> str:
        self.calls += 1
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


@pytest.fixture(autouse=True)
def fmi_forecast(monkeypatch):
    """Keep every test off the network: the forecast request gets a saved reply, and no forecast carries over."""
    fake = FakeFmiForecast()
    monkeypatch.setattr("yovahti.app.fetch_fmi_forecast", fake)
    monkeypatch.setattr("yovahti.app.last_forecast", [])
    return fake
