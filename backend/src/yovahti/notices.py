"""Patrol notices for the planner: the plan of what to tell them, worked out from the forecast. Pure.

A risk window is a run of flagged hours in the square-wide Cold Map forecast, with the zones flagged inside it. Its
causes are named on the notices: the wind chill band, the ice level when the ice banner is up, and the quiet hours
after the market closes. Ice is a cause, not a window of its own: the ice banner already says when, and a window
of its own would put a second clock beside the forecast's.

`plan` gives every notice the current forecast calls for, with the time it is due; the app layer keeps the sent
log and decides what goes out (noticeboard.py). `now` comes from the caller, no I/O (ADR 0001).
"""

from dataclasses import dataclass, field
from datetime import UTC, datetime, time, timedelta

import numpy as np

from yovahti.contracts import ColdMapForecast, IceBanner, IceLevel, NoticeKind, Posture, ZoneForecast
from yovahti.forecast import Zone, _inside
from yovahti.warm_places import helsinki

# --- Assumptions, not confirmed. The viewer shows them as such. ---------------------------------
SHIFT_START_LOCAL = time(22, 0)  # the patrol shift starts at this Helsinki time; placeholder until security tells us
SHIFT_HOURS = 10.0  # the shift's summary covers this span (to 08:00)
HEADS_UP_LEAD = timedelta(minutes=120)  # a heads-up goes out this long before a risk window
MARKET_CLOSES_LOCAL = time(20, 0)  # after this the square is emptier...
QUIET_UNTIL_LOCAL = time(6, 0)  # ...until this; the pedestrian counters' quietest hours are 02 to 06

PLAN_HOURS = 16  # forecast hours the plan looks at: the shift plus the heads-up lead and some
MATCH_SLACK = timedelta(hours=3)  # a window not yet begun whose start moved less than this is the same window
ZONES_NAMED = 3  # at most this many zones on a notice


@dataclass(frozen=True)
class Settings:
    shift_start_local: time = SHIFT_START_LOCAL
    shift_hours: float = SHIFT_HOURS
    heads_up_lead: timedelta = HEADS_UP_LEAD
    market_closes_local: time = MARKET_CLOSES_LOCAL
    quiet_until_local: time = QUIET_UNTIL_LOCAL


@dataclass(frozen=True)
class WindowZone:
    zone_id: str
    name: str
    first_flagged: datetime  # within the window
    typical_wind_chill_c: float | None  # at that hour


@dataclass(frozen=True)
class RiskWindow:
    start: datetime  # the first flagged hour
    end: datetime  # one hour after the last flagged hour
    open_ended: bool  # the run reaches the last forecast hour, so it may go on
    worst_wind_chill_c: float  # the coldest of its hours, at the square's most exposed spot
    response_needed_min: float  # the shortest of its hours
    zones: list[WindowZone]  # flagged inside it, first flagged first, then coldest
    causes: list[str]


@dataclass(frozen=True)
class Planned:
    """One notice the plan calls for. `window` is None for a shift summary."""

    kind: NoticeKind
    due_at: datetime
    text: str
    window: RiskWindow | None = None
    zone_ids: list[str] = field(default_factory=list)


def _local(t: datetime) -> str:
    return helsinki(t).strftime("%H:%M")


def _c(v: float) -> str:
    return f"{v:.0f} °C".replace("-", "−")


def _span(minutes: float) -> str:
    """ "1 h 20 min", "45 min"."""
    m = max(round(minutes), 0)
    return f"{m // 60} h {m % 60} min" if m >= 60 and m % 60 else f"{m // 60} h" if m >= 60 else f"{m} min"


def shift_start(now: datetime, settings: Settings | None = None) -> datetime:
    """The start of the shift running at `now`, or of the next one between shifts, in UTC."""
    settings = settings or Settings()
    local = helsinki(now)
    start = local.replace(
        hour=settings.shift_start_local.hour, minute=settings.shift_start_local.minute, second=0, microsecond=0
    )
    if start > local:
        start -= timedelta(days=1)
    if local >= start + timedelta(hours=settings.shift_hours):
        start += timedelta(days=1)
    return start.astimezone(UTC)


def quiet_hours(t: datetime, settings: Settings | None = None) -> bool:
    """Whether the hour starting at `t` is in the quiet hours after the market closes (Helsinki time)."""
    settings = settings or Settings()
    clock = helsinki(t).time()
    closes, until = settings.market_closes_local, settings.quiet_until_local
    return clock >= closes or clock < until if closes > until else closes <= clock < until


def _ice_cause(ice: IceBanner | None, window_start: datetime) -> str | None:
    if ice is None or ice.level is IceLevel.NONE or (ice.until is not None and ice.until <= window_start):
        return None
    reason = next((r.text for r in ice.reasons if r.level == ice.level), "")
    return f"{'ice' if ice.level is IceLevel.LOCAL else 'regional ice notice'}: {reason}"


def _window_zones(zones: list[ZoneForecast], start: datetime, end: datetime) -> list[WindowZone]:
    found = []
    for z in zones:
        hour = next((h for h in z.hours if start <= h.time < end and h.flagged), None)
        if hour is not None:
            found.append(WindowZone(z.zone_id, z.name, hour.time, hour.typical_wind_chill_c))
    mildest = float("inf")  # a zone without a value goes last among those flagged at the same hour
    return sorted(found, key=lambda w: (w.first_flagged, _or(w.typical_wind_chill_c, mildest)))


def _or(v: float | None, default: float) -> float:
    return default if v is None else v


def risk_windows(
    forecast: ColdMapForecast, ice: IceBanner | None, settings: Settings | None = None
) -> list[RiskWindow]:
    """The runs of flagged square-wide hours, each with the zones flagged inside it and its causes."""
    settings = settings or Settings()
    hours = forecast.hours
    limit = forecast.assumptions.patrol_response_min
    windows = []
    i = 0
    while i < len(hours):
        if not hours[i].flagged:
            i += 1
            continue
        j = i
        while j + 1 < len(hours) and hours[j + 1].flagged:
            j += 1
        run = hours[i : j + 1]
        start, end = run[0].time, run[-1].time + timedelta(hours=1)
        worst = min(run, key=lambda h: h.worst_wind_chill_c)
        need = min(h.response_needed_min for h in run)
        causes = [
            f"wind chill down to {_c(worst.worst_wind_chill_c)} at the most exposed spot: a patrol must reach "
            f"someone within {need:g} min, faster than the assumed {limit:g} min"
        ]
        icy = _ice_cause(ice, start)
        if icy:
            causes.append(icy)
        if any(quiet_hours(h.time, settings) for h in run):
            causes.append(
                f"after the market closes ({settings.market_closes_local:%H:%M}, assumed): the square is emptier, "
                "so nobody else may notice"
            )
        windows.append(
            RiskWindow(
                start=start,
                end=end,
                open_ended=j == len(hours) - 1,
                worst_wind_chill_c=worst.worst_wind_chill_c,
                response_needed_min=need,
                zones=_window_zones(forecast.zones, start, end),
                causes=causes,
            )
        )
        i = j + 1
    return windows


def _until(w: RiskWindow) -> str:
    """The window's end; a window that runs to the forecast's last hour has no end the forecast can tell yet."""
    return "past the end of the forecast" if w.open_ended else _local(w.end)


def _when(w: RiskWindow) -> str:
    return f"from {_local(w.start)} to {_until(w)}" if w.open_ended else f"{_local(w.start)}–{_local(w.end)}"


def _zones_text(w: RiskWindow) -> str:
    if not w.zones:
        return "No zone is flagged by its typical spot; the most exposed spots go first."
    named = ", ".join(f"{z.name} {_local(z.first_flagged)}" for z in w.zones[:ZONES_NAMED])
    more = len(w.zones) - ZONES_NAMED
    return f"Zones first: {named}{f' and {more} more' if more > 0 else ''}."


def summary_text(windows: list[RiskWindow], start: datetime, settings: Settings, scenario: bool) -> str:
    end = start + timedelta(hours=settings.shift_hours)
    head = (
        f"Shift summary (demo: the cold snap's start is taken as the shift start, {_local(start)}–{_local(end)})."
        if scenario
        else f"Shift summary for {_local(start)}–{_local(end)} (shift start assumed)."
    )
    tonight = [w for w in windows if w.start < end]
    if not tonight:
        return f"{head} No risk window in the forecast for this shift."
    parts = [f"{head} {len(tonight)} risk window{'s' if len(tonight) > 1 else ''}:"]
    for k, w in enumerate(tonight, 1):
        parts.append(f"{k}) {_when(w)}: {'; '.join(w.causes)}. {_zones_text(w)}")
    return " ".join(parts)


def heads_up_text(w: RiskWindow, now: datetime) -> str:
    left = (w.start - now).total_seconds() / 60
    return (
        f"Heads-up: a risk window starts at {_local(w.start)} (in {_span(left)}), until {_until(w)}. "
        f"Why: {'; '.join(w.causes)}. {_zones_text(w)}"
    )


def move_now_text(w: RiskWindow) -> str:
    if w.zones:
        z = w.zones[0]
        chill = "" if z.typical_wind_chill_c is None else f", typical wind chill {_c(z.typical_wind_chill_c)}"
        go = f"go to {z.name} (flagged first{chill})"
    else:
        go = "go to the square's most exposed spots"
    return (
        f"Move now: the risk window has begun ({_when(w)}); {go}. Wind chill down to "
        f"{_c(w.worst_wind_chill_c)}: reach anyone down within {w.response_needed_min:g} min."
    )


def stand_down_text(window_start: datetime, window_end: datetime) -> str:
    return (
        f"Stand down: the risk window forecast for {_local(window_start)}–{_local(window_end)} is no longer in the "
        "latest forecast."
    )


def plan(
    forecast: ColdMapForecast | None,
    ice: IceBanner | None,
    now: datetime,
    shift: datetime,
    settings: Settings | None = None,
    scenario: bool = False,
) -> list[Planned]:
    """Every notice the current forecast calls for, soonest first: the shift summary at `shift`, and a heads-up
    and a "move now" per risk window. Whether each has gone out already is the caller's business."""
    if forecast is None:
        return []
    settings = settings or Settings()
    windows = risk_windows(forecast, ice, settings)
    out = [Planned(NoticeKind.SHIFT_SUMMARY, shift, summary_text(windows, shift, settings, scenario))]
    for w in windows:
        ids = [z.zone_id for z in w.zones[:ZONES_NAMED]]
        heads_up_at = max(w.start - settings.heads_up_lead, min(now, w.start))
        out.append(Planned(NoticeKind.HEADS_UP, heads_up_at, heads_up_text(w, max(now, heads_up_at)), w, ids))
        out.append(Planned(NoticeKind.MOVE_NOW, w.start, move_now_text(w), w, ids[:1]))
    return sorted(out, key=lambda p: p.due_at)


def same_window(sent: tuple[datetime, datetime], current: tuple[datetime, datetime], now: datetime) -> bool:
    """Whether the window a notice was sent about is `current`: they overlap, or neither has begun and the start
    moved less than MATCH_SLACK. A window that has ended matches only by overlap, so a later one is new."""
    (start, end), (current_start, current_end) = sent, current
    if start < current_end and current_start < end:
        return True
    return start > now and current_start > now and abs(current_start - start) < MATCH_SLACK


# --- Live alerts --------------------------------------------------------------------------------


def zone_at(zones: list[Zone], e: float, n: float) -> Zone | None:
    """The zone the point (EPSG:3067) is in, or None."""
    point_e, point_n = np.array([e]), np.array([n])
    return next((z for z in zones if bool(_inside(z.rings, point_e, point_n)[0])), None)


def patrol_alert_text(
    pole_id: str, zone: str | None, posture: Posture, wind_chill: float | None, since: datetime, now: datetime
) -> str:
    where = f"{pole_id}, {zone}" if zone else f"{pole_id} (outside the zones)"
    chill = "" if wind_chill is None else f", wind chill {_c(wind_chill)} at the spot"
    minutes = (now - since).total_seconds() / 60
    return f"Patrol Alert at {where}: {posture.value} since {_local(since)} ({_span(minutes)}){chill}. Send a patrol."


def check_in_text(pole_id: str, zone: str | None, posture: Posture, wind_chill: float | None) -> str:
    where = f"{pole_id}, {zone}" if zone else pole_id
    chill = "" if wind_chill is None else f", wind chill {_c(wind_chill)}"
    return f"Check-in at {where}: {posture.value}{chill}. The Pole is asking by voice."
