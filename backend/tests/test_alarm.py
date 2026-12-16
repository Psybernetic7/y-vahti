"""The timed alarm for a Track lying or sitting still: each band, the response window, the repeat Check-in, the
hard cap, sitting, and mild weather. Simulated times (2025), one tick a second."""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

import pytest

from yovahti import alarm
from yovahti.alarm import BANDS, StillSpell, band_of, lying_times
from yovahti.contracts import Posture, SensorEvent, Stage
from yovahti.engine import Engine
from yovahti.forecast import ShelterCache, forecast
from yovahti.weather import Weather, wind_chill_c

T0 = datetime(2025, 12, 13, 1, 0, tzinfo=UTC)


@dataclass
class Story:
    check_ins: list[float] = field(default_factory=list)  # seconds after going still
    alert: float | None = None
    ended: float | None = None
    scores: dict[float, float] = field(default_factory=dict)


def play(
    wind_chill: float,
    seconds: int,
    posture: Callable[[int], Posture] = lambda s: Posture.LYING,
    motion: Callable[[int, Story], float] = lambda s, story: 0.03,
) -> Story:
    """A still spell from T0, ticking each second with the posture and motion the callbacks give."""
    story = Story()
    spell = StillSpell.begin(T0, posture(0))
    for s in range(1, seconds + 1):
        check_in, ended = spell.advance(T0 + timedelta(seconds=s), posture(s), motion(s, story), wind_chill)
        if ended:
            story.ended = s
            break
        if check_in:
            story.check_ins.append(s)
        if spell.alert_at is not None and story.alert is None:
            story.alert = s
        story.scores[s] = spell.score
    return story


def answers_each_check_in(s: int, story: Story) -> float:
    """Moves clearly for 12 s, starting 5 s after each Check-in."""
    return 0.5 if any(c + 5 <= s < c + 17 for c in story.check_ins) else 0.03


# wind chill at each band's middle, Check-in (min), hard cap (min): mildest first. At the middles the sliding
# times and the whole bands agree
TABLE = [(5.0, 3.0, 10.0), (-5.0, 2.5, 8.0), (-15.0, 2.0, 6.0), (-24.0, 1.5, 5.0), (-34.0, 1.0, 4.0)]


@pytest.mark.parametrize(("wind_chill", "check_in_min", "_cap"), TABLE)
def test_lying_still_checks_in_by_band_and_no_response_brings_the_patrol_alert_90_s_later(
    wind_chill, check_in_min, _cap
):
    story = play(wind_chill, 15 * 60)
    assert story.check_ins == [check_in_min * 60]
    assert story.alert == check_in_min * 60 + 90


@pytest.mark.parametrize(("wind_chill", "check_in_min", "cap_min"), TABLE)
def test_answering_every_check_in_still_ends_in_a_patrol_alert_at_the_hard_cap(wind_chill, check_in_min, cap_min):
    story = play(wind_chill, 15 * 60, motion=answers_each_check_in)
    assert story.alert == cap_min * 60  # movement never reset it
    # The first Check-in by the band, then one 3 min after each response (the 10th second of movement)
    expected, at = [], check_in_min * 60
    while at < cap_min * 60:
        expected.append(at)
        at += 15 + 3 * 60
    assert story.check_ins == expected


def test_the_band_edges_belong_to_the_milder_band():
    assert [band_of(w) for w in (0.0, -0.1, -10.0, -10.1, -20.0, -20.1, -28.0, -28.1)] == [0, 1, 1, 2, 2, 3, 3, 4]


def test_between_band_middles_the_times_slide_and_with_the_switch_off_they_step():
    assert lying_times(-19.5) == pytest.approx((1.75, 5.5))  # half way from -15 °C (2, 6) to -24 °C (1.5, 5)
    assert lying_times(-19.5, sliding=False) == (2.0, 6.0)  # the -10 to -20 °C band
    assert lying_times(-20.5, sliding=False) == (1.5, 5.0)
    assert lying_times(15.0) == (3.0, 10.0) and lying_times(-50.0) == (1.0, 4.0)  # held beyond the end middles
    assert alarm.SLIDING_TIMES  # chosen on 2026-12-16


def test_a_degree_of_shelter_always_brings_the_check_in_later():
    assert play(-20.4, 600).check_ins[0] > play(-25.1, 600).check_ins[0]


def test_the_times_only_shorten_within_a_spell():
    spell = StillSpell.begin(T0, Posture.LYING)
    assert spell.advance(T0 + timedelta(seconds=30), Posture.LYING, 0.03, -34.0) == (False, False)  # 1 min
    assert spell.advance(T0 + timedelta(seconds=60), Posture.LYING, 0.03, 5.0) == (True, False)  # not back to 3


def test_nine_seconds_of_movement_is_no_response():
    def stirs(s: int, story: Story) -> float:
        return 0.5 if any(c + 5 <= s < c + 14 for c in story.check_ins) else 0.03

    story = play(-24.0, 10 * 60, motion=stirs)
    assert story.alert == 90 + 90


def test_movement_above_0_3_only_counts():
    story = play(-24.0, 10 * 60, motion=lambda s, story: 0.3 if story.check_ins else 0.03)
    assert story.alert == 90 + 90


def test_sitting_up_answers_the_check_in_but_the_lying_times_and_the_cap_still_hold():
    story = play(-24.0, 10 * 60, posture=lambda s: Posture.SITTING if s >= 100 else Posture.LYING)
    assert story.ended is None and story.check_ins == [90, 100 + 3 * 60]
    assert story.alert == 5 * 60  # the lying cap at -24 °C, before the repeat Check-in's 90 s are up


def test_sitting_still_takes_three_times_as_long_and_three_minutes_without_a_response():
    story = play(-24.0, 30 * 60, posture=lambda s: Posture.SITTING)
    assert story.check_ins == [3 * 90]
    assert story.alert == 3 * 90 + 3 * 60


def test_a_sitter_who_stirs_to_answer_gets_a_repeat_check_in_9_min_later_and_the_cap_still_runs():
    story = play(-24.0, 30 * 60, posture=lambda s: Posture.SITTING, motion=answers_each_check_in)
    assert story.ended is None
    assert story.check_ins == [3 * 90, 3 * 90 + 15 + 9 * 60]  # 9 min after the 10th second of moving
    assert story.alert == 3 * 5 * 60  # three times the lying cap


def test_a_sitter_moving_for_two_minutes_without_a_break_is_alright_and_the_spell_ends():
    story = play(-24.0, 10 * 60, posture=lambda s: Posture.SITTING, motion=lambda s, story: 0.5 if s >= 30 else 0.03)
    assert story.ended == 30 + 2 * 60 and story.check_ins == [] and story.alert is None


def test_lying_and_moving_for_two_minutes_doesnt_end_the_spell():
    story = play(-24.0, 10 * 60, motion=lambda s, story: 0.5)
    assert story.ended is None and story.check_ins[0] == 90 and story.alert == 5 * 60


def test_a_sitter_who_never_answers_by_moving_but_stays_sitting_reaches_the_cap_of_30_min_when_mild():
    # Lies down at once, then sits up after the Check-in: the lying times hold, so the cap is 10 min, not 30
    story = play(5.0, 40 * 60, posture=lambda s: Posture.LYING if s < 200 else Posture.SITTING)
    assert story.alert is not None and story.alert <= 10 * 60
    sitting = play(5.0, 40 * 60, posture=lambda s: Posture.SITTING)
    assert sitting.check_ins == [9 * 60] and sitting.alert == 9 * 60 + 3 * 60


def test_the_score_shows_how_far_along_the_timeline_a_still_track_is():
    story = play(-24.0, 10 * 60)
    assert story.scores[45] == pytest.approx(20.0)  # half way to the Check-in
    assert story.scores[90] == pytest.approx(alarm.CHECK_IN_SCORE)
    assert story.scores[135] == pytest.approx(57.5)  # half way through the response window
    assert story.scores[180] == 100.0  # Patrol Alert
    assert list(story.scores.values()) == sorted(story.scores.values())


def test_a_colder_band_during_the_spell_brings_the_check_in_sooner():
    spell = StillSpell.begin(T0, Posture.LYING)
    assert spell.advance(T0 + timedelta(seconds=70), Posture.LYING, 0.03, -15.0) == (False, False)  # 2 min band
    assert spell.advance(T0 + timedelta(seconds=71), Posture.LYING, 0.03, -35.0) == (True, False)  # 1 min band


def test_the_forecast_reads_the_same_bands_as_the_live_alarm():
    bands = forecast([], ShelterCache(None, [], []), T0).assumptions.bands
    assert [(b.check_in_min, b.patrol_alert_cap_min, b.target_to_reach_min) for b in bands] == [
        (b.check_in_min, b.cap_min, b.target_to_reach_min) for b in BANDS
    ]


# --- Through the engine ----------------------------------------------------------


def lying_event(t: datetime, motion: float = 0.03, posture: str = "lying") -> SensorEvent:
    return SensorEvent(
        pole_id="POLE_04",
        timestamp=t,
        source="test",
        detections=[dict(sensor_track_id="a", lon=23.761, lat=61.498, posture=posture, motion_level=motion)],
    )


def run_engine(weather: Weather, seconds: int, motion: Callable[[int], float] = lambda s: 0.03):
    engine = Engine(weather)
    stages, prompts = {}, []
    for s in range(seconds + 1):
        t = T0 + timedelta(seconds=s)
        engine.ingest(lying_event(t, motion(s)), t)
        state = engine.step(t)
        stages[s] = state.active_incidents[0].stage if state.active_incidents else Stage.NORMAL
        prompts += [(s, p.pole_id) for p in state.voice_prompts]
    return stages, prompts


def first(stages: dict[int, Stage], stage: Stage) -> int | None:
    return next((s for s, st in stages.items() if st is stage), None)


def test_someone_lying_still_on_a_mild_night_gets_a_patrol_alert_within_ten_minutes():
    mild = Weather(temp_c=5.0, wind_ms=2.0, wind_dir_deg=200)
    assert wind_chill_c(mild.temp_c, mild.wind_ms) >= 0  # the mildest band
    stages, _ = run_engine(mild, 15 * 60)
    assert first(stages, Stage.CHECK_IN) == 3 * 60 and first(stages, Stage.PATROL_ALERT) == 3 * 60 + 90
    # Stirs for 12 s at 3:10, 6:30 and 9:50, answering each Check-in: the hard cap still comes at 10 min
    answered, _ = run_engine(mild, 15 * 60, motion=lambda s: 0.5 if s >= 190 and (s - 190) % 200 < 12 else 0.03)
    assert first(answered, Stage.CHECK_IN) == 3 * 60 and first(answered, Stage.PATROL_ALERT) == 10 * 60


def test_every_check_in_speaks_once():
    mild = Weather(temp_c=5.0, wind_ms=2.0, wind_dir_deg=200)
    # Moves from 3:05, which is a response at 3:15 (10 s of it), so the repeat Check-in comes at 6:15
    _, prompts = run_engine(mild, 9 * 60, motion=lambda s: 0.5 if 185 <= s < 197 else 0.03)
    assert prompts == [(3 * 60, "POLE_04"), (195 + 3 * 60, "POLE_04")]


def test_lying_starts_the_timer_even_when_moving_hard():
    # A seizure: lying, motion 0.6 throughout. Each 10 s of it answers a Check-in, so only the cap brings help
    mild = Weather(temp_c=5.0, wind_ms=2.0, wind_dir_deg=200)
    stages, _ = run_engine(mild, 15 * 60, motion=lambda s: 0.6)
    assert first(stages, Stage.CHECK_IN) == 3 * 60 and first(stages, Stage.PATROL_ALERT) == 10 * 60


def test_getting_up_ends_the_still_spell_and_the_incident():
    engine = Engine(Weather(-15.2, 6.4, 200))
    for s in range(0, 200):
        t = T0 + timedelta(seconds=s)
        engine.ingest(lying_event(t, 0.6 if s >= 150 else 0.03, "standing" if s >= 150 else "lying"), t)
        state = engine.step(t)
        if s == 120:
            assert state.active_incidents[0].stage is Stage.CHECK_IN
    assert state.active_incidents == [] and all(t.spell is None for t in engine.tracks.values())
