import pytest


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
