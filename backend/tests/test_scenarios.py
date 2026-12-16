"""The demo scenarios, played through the real engine on a simulated clock at 60x."""

import json
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from yovahti.contracts import Concern, ScenarioName, Stage, Stall
from yovahti.engine import Engine
from yovahti.layout import MARKET_FILE
from yovahti.poles import load_poles
from yovahti.routing import load_buildings
from yovahti.scenarios import ScenarioSource
from yovahti.weather import Weather

T0 = datetime(2025, 12, 13, 1, 0, tzinfo=UTC)
COLD = Weather(temp_c=-15.2, wind_ms=6.4, wind_dir_deg=200)
# The Christmas market's stalls, which the backend starts with when no layout has been saved
MARKET_STALLS = [Stall(**s) for s in json.loads(MARKET_FILE.read_text(encoding="utf-8"))["stalls"]]


def play(name: ScenarioName, minutes: int, tick_s: int = 60, keep_every_s: int = 60):
    """Run one scenario with 60 s ticks (one wall second at 60x) on the market square; return engine,
    states and Poles seen. A state is kept every `keep_every_s`, by default once a minute. The engine
    scores what it sees at each tick, so a person who changes within a minute needs shorter ticks."""
    poles = load_poles()
    engine, source = Engine(COLD, poles=poles, buildings=load_buildings()), ScenarioSource(poles)
    engine.set_stalls(MARKET_STALLS)
    source.start(name, T0)
    states, poles_seen = [], set()
    for k in range(1, minutes * 60 // tick_s + 1):
        now = T0 + timedelta(seconds=k * tick_s)
        for t, ev in source.events_until(now):
            engine.ingest(ev, t)
            poles_seen.add(ev.pole_id)
        state = engine.step(now)
        if k * tick_s % keep_every_s == 0:
            states.append(state)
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


def test_tram_stop_sitter_needs_a_check_in_but_no_patrol():
    _, states, poles_seen = play(ScenarioName.TRAM_STOP_SITTER, 30, tick_s=5)
    assert poles_seen
    assert states[5].active_incidents[0].stage == Stage.CHECK_IN
    assert all(i.stage == Stage.CHECK_IN for st in states[5:] for i in st.active_incidents)
    assert all(st.active_incidents for st in states[5:])


def test_passer_by_never_raises_an_incident():
    _, states, poles_seen = play(ScenarioName.PASSER_BY, 25)
    assert poles_seen, "the passer-by was never seen by any Pole"
    assert all(st.active_incidents == [] for st in states)


def test_shelter_contrast_exposed_sitter_needs_a_check_in_first():
    engine, states, poles_seen = play(ScenarioName.SHELTER_CONTRAST, 6, tick_s=1, keep_every_s=1)
    assert poles_seen == {"POLE_11", "POLE_21"}  # the exposed sitter's Pole and the sheltered one's
    check_in_at: dict[str, int] = {}  # track_id -> simulated seconds
    incidents: dict[str, list] = {}
    for elapsed_s, state in enumerate(states, start=1):
        for i in state.active_incidents:
            if i.track_id not in check_in_at:
                assert i.stage == Stage.CHECK_IN
                check_in_at[i.track_id] = elapsed_s
            incidents.setdefault(i.track_id, []).append(i)
    assert len(check_in_at) == 2 and set(engine.tracks) == set(check_in_at), "each sitter should be one Track"
    # Seen throughout: once in Check-in, each stays in every state, and both are still Immobile
    for tid, first in check_in_at.items():
        assert all(any(i.track_id == tid for i in st.active_incidents) for st in states[first - 1 :])
        assert all(i.concern == Concern.IMMOBILE for i in incidents[tid])
    # The exposed sitter is the northern one, on open ground by POLE_11
    exposed, sheltered = sorted(check_in_at, key=lambda tid: -incidents[tid][0].lat)
    assert incidents[exposed][0].nearest_pole_id == "POLE_11"
    assert incidents[exposed][0].local_wind_chill_c < incidents[sheltered][0].local_wind_chill_c
    assert check_in_at[sheltered] - check_in_at[exposed] >= 30


def test_demo_endpoints():
    from yovahti.app import app, scenarios

    with TestClient(app) as client:
        assert "collapse" in client.get("/api/demo/scenarios").json()
        assert client.post("/api/demo/scenario", json={"name": "collapse"}).status_code == 202
        assert len(scenarios.actors) == 1
        assert "shelter_contrast" in client.get("/api/demo/scenarios").json()
        assert client.post("/api/demo/scenario", json={"name": "shelter_contrast"}).status_code == 202
        assert len(scenarios.actors) == 3
        assert client.post("/api/demo/speed", json={"speed": 60}).json() == {"speed": 60}
        assert client.post("/api/demo/speed", json={"speed": 5000}).status_code == 422
        assert client.post("/api/demo/reset").json() == {"speed": 1.0}
        assert scenarios.actors == {}
        assert len(client.get("/api/poles").json()["features"]) == len(load_poles())
