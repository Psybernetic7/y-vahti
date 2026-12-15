import pytest


@pytest.fixture(autouse=True)
def layout_file(tmp_path, monkeypatch):
    """Keep tests away from the real data/layout.json."""
    path = tmp_path / "data" / "layout.json"
    monkeypatch.setattr("yovahti.app.LAYOUT_FILE", path)
    return path
