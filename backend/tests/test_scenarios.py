"""The demo scenarios, played through the real engine on a simulated clock at 60x."""

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from yovahti.contracts import Concern, ScenarioName, Stage
from yovahti.engine import Engine
from yovahti.poles import load_poles
from yovahti.scenarios import ScenarioSource
from yovahti.weather import Weather

T0 = datetime(2025, 12, 13, 1, 0, tzinfo=UTC)
COLD = Weather(temp_c=-15.2, wind_ms=6.4, wind_dir_deg=200)


def play(name: ScenarioName, minutes: int):
    """Run one scenario with 60 s ticks (one wall second at 60x); return engine, states and Poles seen."""
    poles = load_poles()
    engine, source = Engine(COLD, poles=poles), ScenarioSource(poles)
    source.start(name, T0)
    states, poles_seen = [], set()
    for k in range(1, minutes + 1):
        now = T0 + timedelta(minutes=k)
        for t, ev in source.events_until(now):
            engine.ingest(ev, t)
            poles_seen.add(ev.pole_id)
        states.append(engine.step(now))
    return engine, states, poles_seen


def test_collapse_reaches_patrol_alert():
    _, states, _ = play(ScenarioName.COLLAPSE, 12)
    incident = states[-1].active_incidents[0]
    assert incident.stage == Stage.PATROL_ALERT and incident.concern == Concern.IMMOBILE


def test_lost_wanderer_is_one_track_across_several_poles():
    engine, states, poles_seen = play(ScenarioName.LOST_WANDERER, 25)
    assert len(poles_seen) >= 2
    assert len({i.track_id for st in states for i in st.active_incidents}) == 1
    incident = states[-1].active_incidents[0]
    assert incident.concern == Concern.WANDERING and incident.stage != Stage.NORMAL


def test_tram_stop_sitter_and_passer_by_never_raise_an_incident():
    for name in (ScenarioName.TRAM_STOP_SITTER, ScenarioName.PASSER_BY):
        _, states, poles_seen = play(name, 25)
        assert poles_seen, f"{name} was never seen by any Pole"
        assert all(st.active_incidents == [] for st in states), name


def test_demo_endpoints():
    from yovahti.app import app, scenarios

    with TestClient(app) as client:
        assert "collapse" in client.get("/api/demo/scenarios").json()
        assert client.post("/api/demo/scenario", json={"name": "collapse"}).status_code == 202
        assert len(scenarios.actors) == 1
        assert client.post("/api/demo/speed", json={"speed": 60}).json() == {"speed": 60}
        assert client.post("/api/demo/speed", json={"speed": 5000}).status_code == 422
        assert client.post("/api/demo/reset").json() == {"speed": 1.0}
        assert scenarios.actors == {}
        assert len(client.get("/api/poles").json()["features"]) == len(load_poles())
