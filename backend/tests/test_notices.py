"""Patrol notices: the plan from the forecast (notices.py), the sent log (noticeboard.py) and GET /api/notices."""

import json
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

import yovahti.app as app_module
from yovahti.contracts import (
    AmbientWeather,
    ColdMapForecast,
    Concern,
    ForecastAssumptions,
    ForecastHour,
    IceBanner,
    IceLevel,
    IceReason,
    Incident,
    NoticeKind,
    PatrolNotices,
    Posture,
    Stage,
    ZoneForecast,
    ZoneHour,
)
from yovahti.noticeboard import NoticeBoard, TrackFacts
from yovahti.notices import Settings, plan, risk_windows, shift_start

T0 = datetime(2026, 12, 16, 16, 0, tzinfo=UTC)  # 18:00 in Helsinki
LEAD = Settings().heads_up_lead


def hour(k: int) -> datetime:
    return T0 + timedelta(hours=k)


def forecast(flagged: set[int], zone_flagged: dict[str, set[int]] | None = None, hours: int = 16) -> ColdMapForecast:
    """A forecast from T0 with the square flagged in the hours `flagged` (offsets from T0)."""
    zone_flagged = zone_flagged or {}
    return ColdMapForecast(
        source="test",
        scenario=False,
        fetched_at=T0,
        computed_at=T0,
        seam_c=None,
        assumptions=ForecastAssumptions(
            confirmed=False,
            patrol_response_min=8.0,
            temp_offset_c=0.0,
            wind_ratio=1.0,
            bands=[],
            live_alarm_slides=True,
        ),
        first_flagged_at=hour(min(flagged)) if flagged else None,
        hours=[
            ForecastHour(
                time=hour(k),
                weather=AmbientWeather(temp_c=-10.0, wind_ms=5.0, wind_dir_deg=200.0),
                worst_wind_chill_c=-25.0 if k in flagged else -12.0,
                median_wind_chill_c=-15.0,
                band=3 if k in flagged else 1,
                response_needed_min=7.0 if k in flagged else 9.0,
                flagged=k in flagged,
            )
            for k in range(hours)
        ],
        zones=[
            ZoneForecast(
                zone_id=zone_id,
                name=zone_id.replace("_", " "),
                first_flagged_at=hour(min(ks)) if ks else None,
                hours=[
                    ZoneHour(time=hour(k), typical_wind_chill_c=-20.0, band=2, response_needed_min=7.0, flagged=k in ks)
                    for k in range(hours)
                ],
            )
            for zone_id, ks in zone_flagged.items()
        ],
    )


def kinds(board: NoticeBoard) -> list[NoticeKind]:
    return [n.kind for n in board.sent]


# --- The plan ----------------------------------------------------------------------------------


def test_a_forecast_with_one_window_plans_a_summary_a_heads_up_and_a_move_now():
    f = forecast({6, 7, 8}, {"theatre_side": {7, 8}, "west_gates": {8}, "open_square": set()})
    planned = plan(f, None, T0, T0)
    assert [(p.kind, p.due_at) for p in planned] == [
        (NoticeKind.SHIFT_SUMMARY, T0),
        (NoticeKind.HEADS_UP, hour(6) - LEAD),
        (NoticeKind.MOVE_NOW, hour(6)),
    ]
    window = planned[1].window
    assert window is not None and (window.start, window.end) == (hour(6), hour(9))
    assert planned[1].zone_ids == ["theatre_side", "west_gates"]  # flagged first first; the unflagged one is left out
    assert planned[2].zone_ids == ["theatre_side"] and "go to theatre side" in planned[2].text
    assert "1 risk window" in planned[0].text and "00:00–03:00" in planned[0].text  # Helsinki time


def test_a_forecast_with_two_windows_plans_both_and_the_summary_names_both():
    planned = plan(forecast({3, 4, 9}), None, T0, T0)
    assert [p.due_at for p in planned if p.kind is NoticeKind.MOVE_NOW] == [hour(3), hour(9)]
    assert [p.due_at for p in planned if p.kind is NoticeKind.HEADS_UP] == [hour(1), hour(7)]
    assert "2 risk windows" in planned[0].text


def test_a_forecast_with_no_window_plans_only_a_calm_summary():
    planned = plan(forecast(set()), None, T0, T0)
    assert [p.kind for p in planned] == [NoticeKind.SHIFT_SUMMARY]
    assert "No risk window" in planned[0].text


def test_no_forecast_no_plan():
    assert plan(None, None, T0, T0) == []


def test_the_heads_up_goes_the_lead_before_the_window_and_follows_the_setting():
    f = forecast({5})
    assert [p.due_at for p in plan(f, None, T0, T0) if p.kind is NoticeKind.HEADS_UP] == [hour(5) - LEAD]
    short = Settings(heads_up_lead=timedelta(minutes=30))
    assert [p.due_at for p in plan(f, None, T0, T0, short) if p.kind is NoticeKind.HEADS_UP] == [
        hour(5) - timedelta(minutes=30)
    ]


def test_a_window_closer_than_the_lead_gets_its_heads_up_at_once():
    assert [p.due_at for p in plan(forecast({1}), None, T0, T0) if p.kind is NoticeKind.HEADS_UP] == [T0]


def test_the_causes_name_the_band_the_ice_and_the_quiet_hours_after_closing():
    ice = IceBanner(
        level=IceLevel.LOCAL,
        reasons=[IceReason(level=IceLevel.LOCAL, text="Refreeze expected around Wed 21:00")],
        since=T0,
        until=None,
        sources=[],
        note="",
    )
    evening, night = risk_windows(forecast({1, 9}), ice)  # 19:00 and 03:00 in Helsinki
    assert "within 7 min, faster than the assumed 8 min" in evening.causes[0]
    assert any("Refreeze expected" in c for c in evening.causes)
    assert not any("market closes" in c for c in evening.causes)
    assert any("market closes" in c for c in night.causes)


def test_an_ice_hold_that_ends_before_the_window_is_not_a_cause():
    ice = IceBanner(
        level=IceLevel.LOCAL, reasons=[IceReason(level=IceLevel.LOCAL, text="Held")], since=T0, until=hour(2),
        sources=[], note=""
    )  # fmt: skip
    (window,) = risk_windows(forecast({5}), ice)
    assert not any(c.startswith("ice") for c in window.causes)


def test_the_shift_starts_at_22_helsinki_and_between_shifts_the_next_one_is_planned():
    assert shift_start(datetime(2026, 12, 16, 21, 0, tzinfo=UTC)) == datetime(2026, 12, 16, 20, 0, tzinfo=UTC)
    assert shift_start(datetime(2026, 12, 17, 3, 0, tzinfo=UTC)) == datetime(2026, 12, 16, 20, 0, tzinfo=UTC)
    # 14:00 in Helsinki, after the 08:00 end of last night's shift: tonight's
    assert shift_start(datetime(2026, 12, 17, 12, 0, tzinfo=UTC)) == datetime(2026, 12, 17, 20, 0, tzinfo=UTC)


# --- The sent log ------------------------------------------------------------------------------


def run(board: NoticeBoard, f: ColdMapForecast | None, start: datetime, end: datetime, step_min: int = 5) -> None:
    """Re-check every `step_min` from `start` up to and including `end`, always on the same forecast."""
    t = start
    while t <= end:
        board.update(t, plan(f, None, t, T0), "FMI" if f else None)
        t += timedelta(minutes=step_min)


def test_each_notice_goes_out_once_when_it_is_due():
    board = NoticeBoard()
    run(board, forecast({4, 5}), T0, hour(8))
    assert kinds(board) == [NoticeKind.SHIFT_SUMMARY, NoticeKind.HEADS_UP, NoticeKind.MOVE_NOW]
    assert [n.sent_at for n in board.sent] == [T0, hour(4) - LEAD, hour(4)]
    assert board.planned(hour(8)) == []


def test_the_next_planned_notice_is_shown_until_it_goes_out():
    board = NoticeBoard()
    run(board, forecast({4}), T0, T0)
    (first, second) = board.planned(T0)
    assert (first.kind, first.due_at) == (NoticeKind.HEADS_UP, hour(2))
    assert (second.kind, second.due_at) == (NoticeKind.MOVE_NOW, hour(4))


def test_a_window_that_moves_takes_its_move_now_with_it():
    board = NoticeBoard()
    run(board, forecast({4, 5}), T0, hour(2))  # the heads-up goes at 2 h
    assert kinds(board)[-1] is NoticeKind.HEADS_UP
    run(board, forecast({5, 6}), hour(2) + timedelta(minutes=5), hour(7))  # the next forecast has it an hour later
    assert kinds(board) == [NoticeKind.SHIFT_SUMMARY, NoticeKind.HEADS_UP, NoticeKind.MOVE_NOW]
    assert board.sent[-1].sent_at == hour(5) and board.sent[-1].window_start == hour(5)


def test_a_window_that_disappears_after_its_heads_up_gets_a_stand_down():
    board = NoticeBoard()
    run(board, forecast({4, 5}), T0, hour(2))
    run(board, forecast(set()), hour(3), hour(6))
    assert kinds(board) == [NoticeKind.SHIFT_SUMMARY, NoticeKind.HEADS_UP, NoticeKind.STAND_DOWN]
    stand_down = board.sent[-1]
    assert stand_down.sent_at == hour(3) and (stand_down.window_start, stand_down.window_end) == (hour(4), hour(6))
    assert "Stand down" in stand_down.text


def test_a_window_that_ends_as_forecast_gets_no_stand_down():
    board = NoticeBoard()
    run(board, forecast({4}), T0, hour(10))
    assert NoticeKind.STAND_DOWN not in kinds(board)


def test_the_sent_log_is_never_rewritten():
    board = NoticeBoard()
    run(board, forecast({4, 5}), T0, hour(2))
    before = [n.model_dump() for n in board.sent]
    run(board, forecast({6, 7}), hour(2) + timedelta(minutes=5), hour(9))  # moved and re-planned
    assert [n.model_dump() for n in board.sent[: len(before)]] == before
    assert [n.notice_id for n in board.sent] == list(range(1, len(board.sent) + 1))
    assert isinstance(board.sent, tuple)


def test_without_a_forecast_nothing_is_planned_and_nothing_stands_down():
    board = NoticeBoard()
    run(board, forecast({4}), T0, hour(2))
    run(board, None, hour(3), hour(6))
    assert kinds(board) == [NoticeKind.SHIFT_SUMMARY, NoticeKind.HEADS_UP]
    assert board.planned(hour(6)) == []


def incident(stage: Stage, posture: Posture = Posture.LYING, track_id: str = "trk_1") -> Incident:
    return Incident(
        track_id=track_id,
        nearest_pole_id="POLE_04",
        lon=23.76,
        lat=61.498,
        posture=posture,
        concern=Concern.IMMOBILE,
        freeze_risk_score=100.0 if stage is Stage.PATROL_ALERT else 40.0,
        stage=stage,
        local_wind_chill_c=-18.4,
        recommended_action="",
    )


def test_a_patrol_alert_says_where_since_when_the_wind_chill_and_the_posture():
    board = NoticeBoard()
    facts = {"trk_1": TrackFacts("Theatre side", hour(0) - timedelta(minutes=4))}
    board.observe(hour(0) - timedelta(minutes=2), [incident(Stage.CHECK_IN)], facts)
    board.observe(hour(0), [incident(Stage.PATROL_ALERT)], facts)
    board.observe(hour(0) + timedelta(seconds=1), [incident(Stage.PATROL_ALERT)], facts)  # still the same alert
    assert kinds(board) == [NoticeKind.CHECK_IN, NoticeKind.PATROL_ALERT]
    alert = board.sent[-1]
    assert alert.pole_id == "POLE_04" and alert.track_id == "trk_1" and alert.due_at is None
    assert alert.text == (
        "Patrol Alert at POLE_04, Theatre side: lying since 17:56 (4 min), wind chill −18 °C at the spot. "
        "Send a patrol."
    )


def test_a_patrol_alert_after_a_dismissal_is_a_new_notice():
    board = NoticeBoard()
    facts = {"trk_1": TrackFacts(None, None)}
    board.observe(T0, [incident(Stage.PATROL_ALERT, Posture.WALKING)], facts)
    board.observe(hour(1), [], facts)  # dismissed: back to Normal, no Incident
    board.observe(hour(2), [incident(Stage.PATROL_ALERT, Posture.WALKING)], facts)
    assert kinds(board) == [NoticeKind.PATROL_ALERT] * 2
    assert "walking since 20:00" in board.sent[-1].text and "outside the zones" in board.sent[-1].text


def test_live_alerts_go_out_with_or_without_a_forecast():
    board = NoticeBoard()
    board.update(T0, [], None)
    board.observe(T0, [incident(Stage.PATROL_ALERT)], {})
    assert kinds(board) == [NoticeKind.PATROL_ALERT]


# --- Through the app, on the injected clock ------------------------------------------------------


class SteppedClock:
    def __init__(self, t: datetime) -> None:
        self.t = t

    def now(self) -> datetime:
        return self.t

    def set_speed(self, speed: float) -> None:
        pass

    @property
    def speed(self) -> float:
        return 1.0


_days = iter(range(1, 1000))


@pytest.fixture
def stepped(monkeypatch):
    """The app on a clock that only the test moves. Each test starts a day later than the last: the scenario
    source's cursor outlives the demo's Reset, and the real clock never runs backwards."""
    monkeypatch.delenv("YOVAHTI_WEATHER_MODE", raising=False)
    clock = SteppedClock(T0 + timedelta(days=next(_days)))
    monkeypatch.setattr(app_module, "clock", clock)
    monkeypatch.setattr(app_module, "TICK_WALL_S", 3600)  # the test ticks; the background loop waits
    with TestClient(app_module.app) as client:
        client.post("/api/demo/reset")
        yield client, clock
        client.post("/api/demo/reset")  # leave no scripted people or cold snap to the next test file


def play(clock: SteppedClock, until: timedelta, step: timedelta) -> None:
    start = clock.t
    while clock.t - start < until:
        clock.t += step
        app_module.tick()


@pytest.mark.parametrize("step_s", [60, 300])  # 300 engine seconds per tick: the demo at 300x
def test_the_cold_snap_tells_the_whole_story_on_the_demo_clock(stepped, step_s):
    client, clock = stepped
    start = clock.t
    client.post("/api/demo/cold-snap")
    first_flagged = client.get("/api/cold-map/forecast?hours=13").json()["first_flagged_at"]
    assert first_flagged is not None
    first = datetime.fromisoformat(first_flagged)
    play(clock, timedelta(hours=10), timedelta(seconds=step_s))
    body = PatrolNotices.model_validate(client.get("/api/notices").json())
    sent = list(reversed(body.sent))
    assert [n.kind for n in sent] == [NoticeKind.SHIFT_SUMMARY, NoticeKind.HEADS_UP, NoticeKind.MOVE_NOW]
    summary, heads_up, move_now = sent
    assert summary.sent_at == start + timedelta(seconds=step_s) and "cold snap's start" in summary.text
    assert heads_up.due_at == first - LEAD and heads_up.sent_at - heads_up.due_at < timedelta(seconds=step_s)
    assert move_now.due_at == first and move_now.sent_at - first < timedelta(seconds=step_s)
    assert move_now.zone_ids and "Move now" in move_now.text
    assert body.scenario and body.assumptions.shift_starts_at_scenario_start and not body.assumptions.confirmed


def test_the_next_planned_notice_is_in_the_reply_and_reset_clears_the_notices(stepped):
    client, clock = stepped
    client.post("/api/demo/cold-snap")
    play(clock, timedelta(minutes=1), timedelta(minutes=1))
    body = client.get("/api/notices").json()
    assert [n["kind"] for n in body["sent"]] == ["shift_summary"]
    assert body["planned"][0]["kind"] == "heads_up"
    client.post("/api/demo/reset")
    play(clock, timedelta(minutes=1), timedelta(minutes=1))
    body = client.get("/api/notices").json()
    assert body["sent"] == [] and body["planned"] == [] and body["forecast_source"] is None


def test_collapse_ends_in_a_patrol_alert_notice_with_its_pole_and_zone(stepped):
    client, clock = stepped
    client.post("/api/demo/scenario", json={"name": "collapse"})
    play(clock, timedelta(minutes=6), timedelta(seconds=1))
    sent = client.get("/api/notices").json()["sent"]
    assert [n["kind"] for n in sent] == ["patrol_alert", "check_in"]  # newest first
    alert = sent[0]
    assert alert["pole_id"] and alert["text"].startswith(f"Patrol Alert at {alert['pole_id']}, ")
    assert "lying since" in alert["text"] and "wind chill" in alert["text"]


# --- The version the viewer watches ----------------------------------------------------------------


def test_the_version_moves_when_a_notice_is_sent():
    board = NoticeBoard()
    f = forecast({4})
    run(board, f, T0, hour(2) - timedelta(minutes=5))  # the summary has gone; the heads-up is due at 2 h
    before = board.version
    board.update(hour(2), plan(f, None, hour(2), T0), "FMI")
    assert board.sent[-1].kind is NoticeKind.HEADS_UP and board.version > before


def test_the_version_moves_when_the_plan_changes_without_a_notice():
    board = NoticeBoard()
    run(board, forecast({6}), T0, hour(1))
    before, sent = board.version, len(board.sent)
    board.update(hour(1) + timedelta(minutes=5), plan(forecast({7}), None, hour(1), T0), "FMI")  # the window moved
    assert len(board.sent) == sent and board.version > before


def test_the_version_stays_on_an_unchanged_tick():
    board = NoticeBoard()
    f = forecast({6})
    run(board, f, T0, hour(1))
    before = board.version
    board.update(hour(1) + timedelta(minutes=5), plan(f, None, hour(1), T0), "FMI")
    board.observe(hour(1) + timedelta(minutes=5), [], {})
    assert board.version == before


def test_the_version_moves_on_a_live_alert_and_on_reset():
    board = NoticeBoard()
    before = board.version
    board.observe(T0, [incident(Stage.PATROL_ALERT)], {})
    after_alert = board.version
    board.reset()
    assert before < after_alert < board.version  # never back: a viewer that saw the old number still asks again


def test_the_live_state_carries_the_version_the_notices_reply_rests_on(stepped):
    client, clock = stepped
    client.post("/api/demo/cold-snap")
    clock.t += timedelta(minutes=1)
    first = json.loads(app_module.tick())["notices_version"]
    clock.t += timedelta(minutes=1)
    assert json.loads(app_module.tick())["notices_version"] == first  # nothing new: the viewer doesn't ask
    assert client.get("/api/notices").json()["sent"][0]["kind"] == "shift_summary"
