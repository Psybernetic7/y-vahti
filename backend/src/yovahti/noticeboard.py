"""The sent log of patrol notices, and what goes out when. Stateful, so the app layer owns it (ADR 0001).

Every tick the app hands over the plan worked out again from the latest forecast (notices.plan) and the live
Incidents. A planned notice goes out only when its time comes under the plan of that tick, so a window that moved
takes its notices with it. A window whose heads-up went out but which has left the forecast before its "move now"
gets a stand-down. The log is append-only: planned and sent can be compared afterwards.
`now` always comes from the caller.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta

from yovahti.contracts import Incident, Notice, NoticeKind, PlannedNotice, Posture, Stage
from yovahti.notices import Planned, Settings, check_in_text, patrol_alert_text, same_window, stand_down_text

PLANNED_SHOWN = 3


@dataclass(frozen=True)
class TrackFacts:
    """What the engine knows of a Track beyond its Incident: its zone and since when it has been down."""

    zone: str | None
    down_since: datetime | None


@dataclass(frozen=True)
class _SentWindow:
    source: str
    kind: NoticeKind
    start: datetime
    end: datetime


class NoticeBoard:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or Settings()
        self.version = 0  # goes up whenever the sent or planned notices change, never back, so a viewer can't miss one
        self.reset()

    def reset(self) -> None:
        """Forget everything (the demo's Reset). The version goes on up: the notices changed."""
        self.version += 1
        self._log: list[Notice] = []
        self._windows: list[_SentWindow] = []  # the windows notices went out about, by source
        self._summaries: set[tuple[str, datetime]] = set()  # (source, shift start)
        self._stood_down: set[_SentWindow] = set()
        self._stages: dict[str, Stage] = {}  # the last Stage noticed per Track
        self._plan: list[Planned] = []
        self._source: str | None = None
        self._planned_seen: list[PlannedNotice] = []
        self.computed_at: datetime | None = None

    @property
    def sent(self) -> tuple[Notice, ...]:
        """Oldest first. A tuple: nobody outside can rewrite it."""
        return tuple(self._log)

    @property
    def source(self) -> str | None:
        return self._source

    def _send(
        self, kind: NoticeKind, now: datetime, text: str, *, due_at: datetime | None = None, **extra: object
    ) -> Notice:
        self.version += 1
        notice = Notice.model_validate(
            {"notice_id": len(self._log) + 1, "kind": kind, "sent_at": now, "due_at": due_at, "text": text, **extra}
        )
        self._log.append(notice)
        return notice

    def _sent(self, source: str, kind: NoticeKind, window: tuple[datetime, datetime], now: datetime) -> bool:
        return any(
            s.source == source and s.kind is kind and same_window((s.start, s.end), window, now) for s in self._windows
        )

    def _open(self, p: Planned, source: str, now: datetime) -> bool:
        """Whether a planned notice still has to go out, whenever it is due."""
        if p.kind is NoticeKind.SHIFT_SUMMARY:
            return (source, p.due_at) not in self._summaries and now < p.due_at + timedelta(
                hours=self.settings.shift_hours
            )
        if p.window is None:
            return False
        span = (p.window.start, p.window.end)
        if self._sent(source, p.kind, span, now):
            return False
        if p.kind is NoticeKind.HEADS_UP:  # too late for a heads-up once it has begun: the "move now" says it
            return now < p.window.start and not self._sent(source, NoticeKind.MOVE_NOW, span, now)
        return now < p.window.end

    def update(self, now: datetime, plan: list[Planned], source: str | None) -> list[Notice]:
        """Re-check against this tick's plan and send what is due. `source` names the forecast the plan rests on
        (None without one); only windows from the same source are compared."""
        self.computed_at, self._plan, self._source = now, plan, source
        out = [] if source is None else self._send_due(now, plan, source)
        planned = self.planned(now)
        if planned != self._planned_seen:  # a window moved, came or went, or the next notice went out
            self._planned_seen = planned
            self.version += 1
        return out

    def _send_due(self, now: datetime, plan: list[Planned], source: str) -> list[Notice]:
        out: list[Notice] = []
        for p in plan:
            if p.due_at > now or not self._open(p, source, now):
                continue
            if p.kind is NoticeKind.SHIFT_SUMMARY or p.window is None:
                self._summaries.add((source, p.due_at))
                out.append(self._send(p.kind, now, p.text, due_at=p.due_at))
                continue
            w = p.window
            self._windows.append(_SentWindow(source, p.kind, w.start, w.end))
            extra = {"window_start": w.start, "window_end": w.end, "zone_ids": p.zone_ids}
            out.append(self._send(p.kind, now, p.text, due_at=p.due_at, **extra))
        # A heads-up whose window has left the forecast before its "move now": stand down
        current = [(p.window.start, p.window.end) for p in plan if p.kind is NoticeKind.MOVE_NOW and p.window]
        for s in list(self._windows):
            if s.source != source or s.kind is not NoticeKind.HEADS_UP or s in self._stood_down:
                continue
            span = (s.start, s.end)
            if self._sent(source, NoticeKind.MOVE_NOW, span, now) or any(same_window(span, c, now) for c in current):
                continue
            self._stood_down.add(s)
            text = stand_down_text(s.start, s.end)
            out.append(self._send(NoticeKind.STAND_DOWN, now, text, window_start=s.start, window_end=s.end))
        return out

    def observe(self, now: datetime, incidents: list[Incident], facts: dict[str, TrackFacts]) -> list[Notice]:
        """Live alerts, whatever the forecast says: a notice when a Track reaches Patrol Alert, and a quiet line
        when it reaches Check-in from Normal."""
        out: list[Notice] = []
        seen = set()
        for i in incidents:
            seen.add(i.track_id)
            before = self._stages.get(i.track_id, Stage.NORMAL)
            self._stages[i.track_id] = i.stage
            if i.stage is before:
                continue
            f = facts.get(i.track_id, TrackFacts(None, None))
            pole = i.nearest_pole_id
            if i.stage is Stage.PATROL_ALERT:
                down = f.down_since is not None and i.posture in (Posture.LYING, Posture.SITTING)
                since = f.down_since if down and f.down_since is not None else now
                text = patrol_alert_text(i.nearest_pole_id, f.zone, i.posture, i.local_wind_chill_c, since, now)
                out.append(self._send(NoticeKind.PATROL_ALERT, now, text, pole_id=pole, track_id=i.track_id))
            elif i.stage is Stage.CHECK_IN and before is Stage.NORMAL:
                text = check_in_text(i.nearest_pole_id, f.zone, i.posture, i.local_wind_chill_c)
                out.append(self._send(NoticeKind.CHECK_IN, now, text, pole_id=pole, track_id=i.track_id))
        for gone in set(self._stages) - seen:  # back to Normal, dismissed, or left: a new alert is a new notice
            del self._stages[gone]
        return out

    def planned(self, now: datetime) -> list[PlannedNotice]:
        """The next notices of the last plan that have not gone out, soonest first."""
        source = self._source
        if source is None:
            return []
        coming = [
            PlannedNotice(
                kind=p.kind,
                due_at=p.due_at,
                text=p.text,
                window_start=p.window.start if p.window else None,
                window_end=p.window.end if p.window else None,
                zone_ids=p.zone_ids,
            )
            for p in self._plan
            if self._open(p, source, now)
        ]
        return coming[:PLANNED_SHOWN]
