"""Engine behaviour, driven with simulated times (2025) so nothing here depends on the wall clock."""

import math
from datetime import UTC, datetime, timedelta

import pytest
from pyproj import Transformer

from yovahti.contracts import Concern, OperatorAction, SensorEvent, Stage
from yovahti.engine import Engine
from yovahti.weather import Weather, wind_chill_c

T0 = datetime(2025, 12, 13, 1, 0, tzinfo=UTC)
COLD = Weather(temp_c=-15.2, wind_ms=6.4, wind_dir_deg=200)  # wind chill about -25 °C
_to_wgs = Transformer.from_crs(3067, 4326, always_xy=True)
E0, N0 = 327560.0, 6822580.0  # middle of Keskustori


def at(de: float, dn: float) -> tuple[float, float]:
    return _to_wgs.transform(E0 + de, N0 + dn)


def event(t, pole, sid, de, dn, posture, motion, bpm=14.0):
    lon, lat = at(de, dn)
    return SensorEvent(
        pole_id=pole,
        timestamp=t,
        source="test",
        detections=[
            dict(sensor_track_id=sid, lon=lon, lat=lat, posture=posture, motion_level=motion, breathing_bpm=bpm)
        ],
    )


def run(engine, seconds, make_event, every=1):
    """Feed one event per `every` seconds and step; return the LiveState of each step."""
    states = []
    for s in range(0, seconds + 1, every):
        t = T0 + timedelta(seconds=s)
        ev = make_event(s, t)
        if ev is not None:
            engine.ingest(ev, t)
        states.append(engine.step(t))
    return states


def first_time(states, stage):
    return next(
        (i for i, st in enumerate(states) if st.active_incidents and st.active_incidents[0].stage == stage), None
    )


def test_wind_chill_formula():
    assert wind_chill_c(-15.0, 6.4) == pytest.approx(-24.8, abs=0.05)
    assert wind_chill_c(-15.2, 0.5) == -15.2  # calm: formula not defined, air temperature


def test_lying_still_escalates_to_check_in_then_patrol_alert():
    eng = Engine(COLD)
    states = run(eng, 15 * 60, lambda s, t: event(t, "POLE_04", "a", 0, 0, "lying", 0.03), every=5)
    check_in, patrol = first_time(states, Stage.CHECK_IN), first_time(states, Stage.PATROL_ALERT)
    assert check_in is not None and patrol is not None
    # About -25 °C wind chill: Check-in after 1.5 min, and no response means Patrol Alert 90 s later
    assert (check_in * 5, patrol * 5) == (90, 180)
    prompts = [p for st in states for p in st.voice_prompts]
    assert len(prompts) == 1 and prompts[0].pole_id == "POLE_04"
    last = states[-1]
    assert last.active_incidents[0].concern == Concern.IMMOBILE
    assert last.light_commands[0].pole_id == "POLE_04" and last.light_commands[0].mode == "steady"


def test_sitting_still_is_immobile():
    states = run(Engine(COLD), 10 * 60, lambda s, t: event(t, "POLE_02", "a", 0, 0, "sitting", 0.05), every=5)
    assert states[-1].active_incidents[0].concern == Concern.IMMOBILE


def test_sitting_but_fidgeting_stays_normal():
    states = run(Engine(COLD), 20 * 60, lambda s, t: event(t, "POLE_02", "a", 0, 0, "sitting", 0.5), every=5)
    assert states[-1].active_incidents == []


def test_passer_by_walking_straight_stays_normal():
    states = run(Engine(COLD), 120, lambda s, t: event(t, "POLE_01", "a", 1.3 * s, 0, "walking", 0.6))
    assert all(st.active_incidents == [] for st in states)


def test_wanderer_keeps_one_track_and_its_risk_across_poles():
    eng = Engine(COLD)

    def wander(s, t):
        # circles of radius 8 m drifting east; crosses from POLE_04's view into POLE_05's at 10 min
        de, dn = 8 * math.cos(s / 8) + 0.02 * s, 8 * math.sin(s / 8)
        pole, sid = ("POLE_04", "a") if s < 600 else ("POLE_05", "x9")
        return event(t, pole, sid, de, dn, "walking", 0.5)

    def score():
        (track,) = eng.tracks.values()
        return track.track_id, track.score

    for s in range(0, 600, 2):
        t = T0 + timedelta(seconds=s)
        eng.ingest(wander(s, t), t)
        eng.step(t)
    tid_before, score_before = score()
    assert score_before > 0
    for s in range(600, 25 * 60 + 1, 2):
        t = T0 + timedelta(seconds=s)
        eng.ingest(wander(s, t), t)
        state = eng.step(t)
    tid_after, score_after = score()
    assert tid_after == tid_before and score_after > score_before
    last = state.active_incidents[0]
    assert last.concern == Concern.WANDERING and last.nearest_pole_id == "POLE_05"
    assert last.stage in (Stage.CHECK_IN, Stage.PATROL_ALERT)


def test_getting_up_and_walking_away_ends_the_incident():
    eng = Engine(COLD)

    def collapse_then_leave(s, t):
        if s < 8 * 60:
            return event(t, "POLE_04", "a", 0, 0, "lying", 0.03)
        return event(t, "POLE_04", "a", 1.2 * (s - 480), 0, "walking", 0.6)

    states = run(eng, 30 * 60, collapse_then_leave, every=2)
    assert first_time(states, Stage.CHECK_IN) is not None
    assert states[-1].active_incidents == []


def test_track_is_forgotten_after_it_leaves():
    eng = Engine(COLD)
    run(eng, 90, lambda s, t: event(t, "POLE_01", "a", 0, 0, "standing", 0.4) if s < 5 else None)
    assert eng.tracks == {}


def test_operator_confirm_and_dismiss():
    eng = Engine(COLD)
    states = run(eng, 12 * 60, lambda s, t: event(t, "POLE_04", "a", 0, 0, "lying", 0.03), every=5)
    tid = states[-1].active_incidents[0].track_id
    assert eng.operator_action(OperatorAction(track_id=tid, decision="confirm"))
    t = T0 + timedelta(minutes=12, seconds=5)
    assert eng.step(t).active_incidents[0].patrol_requested
    assert eng.operator_action(OperatorAction(track_id=tid, decision="dismiss"))
    assert eng.step(t + timedelta(seconds=5)).active_incidents == []
    assert not eng.operator_action(OperatorAction(track_id="trk_none", decision="confirm"))


def test_two_people_side_by_side_get_two_tracks():
    eng = Engine(COLD)
    lon1, lat1 = at(0, 0)
    lon2, lat2 = at(1.0, 0)
    ev = SensorEvent(
        pole_id="POLE_04",
        timestamp=T0,
        source="test",
        detections=[
            dict(sensor_track_id="a", lon=lon1, lat=lat1, posture="standing", motion_level=0.3),
            dict(sensor_track_id="b", lon=lon2, lat=lat2, posture="standing", motion_level=0.3),
        ],
    )
    eng.ingest(ev, T0)
    eng.ingest(ev.model_copy(update={"timestamp": T0 + timedelta(seconds=1)}), T0 + timedelta(seconds=1))
    assert len(eng.tracks) == 2


def test_new_weather_shows_in_the_next_live_state():
    eng = Engine(COLD)
    first = eng.step(T0)
    assert first.weather_mode == "fixed" and first.weather_observed_at is None
    eng.set_weather(Weather(temp_c=-30.0, wind_ms=12.0, wind_dir_deg=45))
    state = eng.step(T0 + timedelta(seconds=1))
    assert (state.ambient_temp_c, state.wind_ms, state.wind_dir_deg) == (-30.0, 12.0, 45)
    assert state.weather_mode == "fixed" and state.weather_observed_at is None


@pytest.mark.parametrize(
    ("colder", "milder"),
    [
        (Weather(-25.0, 6.0, 200), Weather(-5.0, 6.0, 200)),  # colder air
        (Weather(-10.0, 12.0, 200), Weather(-10.0, 3.0, 200)),  # windier
    ],
)
def test_colder_or_windier_weather_builds_risk_faster(colder, milder):
    def minutes_to_check_in(weather):
        eng = Engine(COLD)
        eng.set_weather(weather)
        states = run(eng, 30 * 60, lambda s, t: event(t, "POLE_04", "a", 0, 0, "lying", 0.03), every=5)
        return first_time(states, Stage.CHECK_IN)

    fast, slow = minutes_to_check_in(colder), minutes_to_check_in(milder)
    assert fast is not None and slow is not None and fast < slow
