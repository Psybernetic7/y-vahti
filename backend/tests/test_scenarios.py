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


def test_tram_stop_sitter_answers_the_check_in_nods_off_again_and_the_patrol_is_sent_at_the_sitting_cap():
    _, states, poles_seen = play(ScenarioName.TRAM_STOP_SITTER, 30, tick_s=5, keep_every_s=5)
    assert poles_seen
    at = {5 * (k + 1): st for k, st in enumerate(states)}  # simulated seconds -> LiveState
    stage = {s: st.active_incidents[0].stage if st.active_incidents else Stage.NORMAL for s, st in at.items()}
    spoken = [s for s, st in at.items() if st.voice_prompts]
    # About -20.3 °C: 1.7 min to the Check-in and 5.4 min to the cap when lying, three times that sitting
    check_in = min(s for s, st in stage.items() if st is Stage.CHECK_IN)
    patrol = min(s for s, st in stage.items() if st is Stage.PATROL_ALERT)
    assert (check_in, patrol) == (320, 985)
    # The stir at 6:00 answers it at 6:10; 9 min later they are asked again, then the cap
    assert spoken == [320, 910]
    assert all(stage[s] is Stage.CHECK_IN for s in at if check_in <= s < patrol)
    assert all(stage[s] is Stage.PATROL_ALERT for s in at if s >= patrol)


def test_passer_by_never_raises_an_incident():
    _, states, poles_seen = play(ScenarioName.PASSER_BY, 25)
    assert poles_seen, "the passer-by was never seen by any Pole"
    assert all(st.active_incidents == [] for st in states)


def test_shelter_contrast_exposed_sitter_needs_a_check_in_and_patrol_alert_first():
    engine, states, poles_seen = play(ScenarioName.SHELTER_CONTRAST, 9, tick_s=1, keep_every_s=1)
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
    assert incidents[exposed][0].local_wind_chill_c == -25.1 and incidents[sheltered][0].local_wind_chill_c == -20.4
    # The times slide with the wind chill, so 4.7 °C of shelter brings the Check-in 45 s later
    assert (check_in_at[exposed], check_in_at[sheltered]) == (267, 312)
    patrol_at = {
        tid: next(
            k
            for k, st in enumerate(states, start=1)
            for i in st.active_incidents
            if i.track_id == tid and i.stage == Stage.PATROL_ALERT
        )
        for tid in (exposed, sheltered)
    }
    assert (patrol_at[exposed], patrol_at[sheltered]) == (447, 492)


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


def test_interactive_demo_endpoints():
    """Time of day, click-to-spawn, collapse and clear, with the bodies from the contract."""
    from yovahti.app import app, engine, scenarios

    with TestClient(app) as client:
        client.post("/api/demo/reset")
        lon, lat = client.get("/api/poles").json()["features"][20]["geometry"]["coordinates"]
        assert client.post("/api/demo/time", json={"hour": 3.25}).json()["timestamp"].endswith("01:15:00+00:00")
        assert client.post("/api/demo/time", json={"hour": 24}).status_code == 422

        spot = {"lon": lon, "lat": lat}
        assert client.post("/api/demo/spawn", json=spot).status_code == 202  # mode defaults to guided
        assert client.post("/api/demo/spawn", json=spot | {"mode": "dancing"}).status_code == 422
        (actor,) = scenarios.interactive.values()
        walker = engine.tracks[actor.track_id]
        assert walker.route is not None  # the background tick may recompute Concern, so don't assert on it

        assert client.post("/api/demo/collapse-track", json={"track_id": walker.track_id}).status_code == 202
        assert walker.stage is Stage.PATROL_ALERT
        assert client.post("/api/demo/clear-track", json={"track_id": walker.track_id}).status_code == 202
        assert walker.track_id not in engine.tracks
        assert client.post("/api/demo/clear-track", json={"track_id": walker.track_id}).status_code == 404
        assert client.post("/api/demo/clear-track", json={"track_id": ""}).status_code == 422

        north = {"lon": lon, "lat": lat + 0.0004, "mode": "collapsed"}
        assert client.post("/api/demo/spawn", json=north).status_code == 202
        assert any(t.stage is Stage.PATROL_ALERT for t in engine.tracks.values())
        client.post("/api/demo/reset")
        assert scenarios.interactive == {}
