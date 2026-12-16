"""The alarm rule for a Track lying or sitting still, and the band table it shares with the Cold Map forecast.

Timed, not scored: the colder the wind chill at the Track's spot, the sooner the Check-in and the hard cap, but
nobody lies still for longer than the mildest band's cap without a Patrol Alert. A Check-in that gets no response
brings the Patrol Alert sooner. Sitting runs on the same times, SITTING_FACTOR times slower.
The times are a time-to-discovery budget, not cooling rates. Every number here is a placeholder until the market's
security tells us how fast a patrol can reach someone. Pure: `now` comes from the caller (ADR 0001).
"""

import math
from dataclasses import dataclass
from datetime import datetime, timedelta

from yovahti.contracts import Posture, Stage


@dataclass(frozen=True)
class Band:
    lowest_wind_chill_c: float  # the band holds wind chills from this value up to the next milder band's
    check_in_min: float  # lying still this long: Check-in
    cap_min: float  # lying still this long: Patrol Alert, whatever happened since (the hard cap)
    target_to_reach_min: float  # a patrol should reach the person within this long of them going down
    middle_wind_chill_c: float  # where the band's times hold exactly when SLIDING_TIMES is on


# --- Placeholders, not confirmed. The forecast shows them as such. ---------------------------------------
# Mildest band first. The targets tighten as it gets colder; the forecast's "response needed" is target - cap.
# The middles: the mildest band has no upper end, so its times hold from 0 °C up; the coldest has no lower end, so
# its middle is taken half way to -40 °C, where Environment Canada's frostbite time drops to 5 to 10 min.
BANDS: list[Band] = [
    Band(0.0, 3.0, 10.0, 20.0, 0.0),
    Band(-10.0, 2.5, 8.0, 17.0, -5.0),
    Band(-20.0, 2.0, 6.0, 14.0, -15.0),
    Band(-28.0, 1.5, 5.0, 12.0, -24.0),  # below about -28 °C bare skin can freeze in 10 to 30 min (Environment Canada)
    Band(-math.inf, 1.0, 4.0, 10.0, -34.0),
]
# On: the live alarm's Check-in and cap slide linearly with the wind chill between the band middles, so a degree of
# shelter always counts and a spot near a band edge doesn't flip the story. Off: whole bands, as the forecast shows.
# Sliding chosen by Timo on 2026-12-16.
SLIDING_TIMES = True
SITTING_FACTOR = 3.0  # sitting still: Check-in, cap and repeat Check-in three times later, so benches don't alarm
RESPONSE_WINDOW = timedelta(seconds=90)  # lying: no response this long after a Check-in means Patrol Alert
SITTING_RESPONSE_WINDOW = timedelta(minutes=3)
RESPONSE_MOTION = 0.3  # a response is a posture change, or motion above this...
RESPONSE_HOLD = timedelta(seconds=10)  # ...held this long
REPEAT_CHECK_IN = timedelta(minutes=3)  # answered but still down: Check-in again this long (lying) after the answer
ACTIVE_HOLD = timedelta(minutes=2)  # sitting and moving above RESPONSE_MOTION this long without a break: alright

# The Freeze-Risk Score of a still Track shows how far along its timeline it is: 0 to CHECK_IN_SCORE until the
# Check-in, up to PATROL_SCORE by the Patrol Alert's deadline, 100 once the Patrol Alert is raised. The same
# thresholds as the Wandering score's Stages, so one meter reads the same for both.
CHECK_IN_SCORE = 40.0
PATROL_SCORE = 75.0


def band_of(wind_chill: float) -> int:
    """The index into BANDS of the band this wind chill falls in."""
    return next(i for i, b in enumerate(BANDS) if wind_chill >= b.lowest_wind_chill_c)


def lying_times(wind_chill: float, sliding: bool | None = None) -> tuple[float, float]:
    """(Check-in, hard cap) in minutes for someone lying still at this wind chill.

    Whole bands, or with `sliding` (default SLIDING_TIMES) straight lines between the band middles, holding the
    mildest band's times above its middle and the coldest band's below its middle.
    """
    if not (SLIDING_TIMES if sliding is None else sliding):
        band = BANDS[band_of(wind_chill)]
        return band.check_in_min, band.cap_min
    if wind_chill >= BANDS[0].middle_wind_chill_c:
        return BANDS[0].check_in_min, BANDS[0].cap_min
    for milder, colder in zip(BANDS, BANDS[1:], strict=False):
        if wind_chill >= colder.middle_wind_chill_c:
            k = (milder.middle_wind_chill_c - wind_chill) / (milder.middle_wind_chill_c - colder.middle_wind_chill_c)
            return (
                milder.check_in_min + k * (colder.check_in_min - milder.check_in_min),
                milder.cap_min + k * (colder.cap_min - milder.cap_min),
            )
    return BANDS[-1].check_in_min, BANDS[-1].cap_min


@dataclass
class StillSpell:
    """A Track down on the ground or a bench, from the moment it went down (lying) or still (sitting) until it gets
    up, or, sitting only, until it has been clearly active for ACTIVE_HOLD.

    Once the Track has lain down in a spell, the lying times hold for the rest of it, even if it sits up: being
    found on the ground is what counts. Stirring answers a Check-in but never resets the hard cap. The times only
    ever shorten within a spell: a colder spot brings them forward, a milder one doesn't put them back.
    """

    started: datetime
    posture: Posture
    lay: bool
    check_in_at: datetime | None = None  # the last Check-in
    awaiting: bool = False  # a Check-in that has had no response yet
    next_check_in: datetime | None = None  # the repeat Check-in after a response
    moving_since: datetime | None = None  # for the next response
    active_since: datetime | None = None  # moving above RESPONSE_MOTION without a break since
    alert_at: datetime | None = None
    check_in_after: timedelta | None = None  # the shortest seen in this spell
    cap: timedelta | None = None  # likewise
    lay_when_timed: bool = False  # lying down mid-spell switches to the lying times at once
    score: float = 0.0

    @classmethod
    def begin(cls, now: datetime, posture: Posture) -> "StillSpell":
        return cls(now, posture, lay=posture is Posture.LYING)

    @property
    def stage(self) -> Stage:
        if self.alert_at is not None:
            return Stage.PATROL_ALERT
        return Stage.CHECK_IN if self.check_in_at is not None else Stage.NORMAL

    @property
    def factor(self) -> float:
        return 1.0 if self.lay else SITTING_FACTOR

    def _times(self, wind_chill: float) -> tuple[timedelta, timedelta, timedelta]:
        """(Check-in after, hard cap, response window) now, never longer than earlier in the spell."""
        check_in_min, cap_min = lying_times(wind_chill)
        check_in_after = timedelta(minutes=check_in_min * self.factor)
        cap = timedelta(minutes=cap_min * self.factor)
        if self.check_in_after is not None and self.cap is not None and self.lay == self.lay_when_timed:
            check_in_after, cap = min(check_in_after, self.check_in_after), min(cap, self.cap)
        self.check_in_after, self.cap, self.lay_when_timed = check_in_after, cap, self.lay
        return check_in_after, cap, RESPONSE_WINDOW if self.lay else SITTING_RESPONSE_WINDOW

    def advance(self, now: datetime, posture: Posture, motion: float, wind_chill: float) -> tuple[bool, bool]:
        """Move the spell on to `now`. Returns (a Check-in is due now, the spell has ended)."""
        responded = False
        if posture is not self.posture:
            responded, self.posture = True, posture
            self.lay = self.lay or posture is Posture.LYING
        if motion > RESPONSE_MOTION:
            self.moving_since = self.moving_since or now
            self.active_since = self.active_since or now
            if now - self.moving_since >= RESPONSE_HOLD:
                responded, self.moving_since = True, now  # another response needs another RESPONSE_HOLD
        else:
            self.moving_since = self.active_since = None
        if not self.lay and self.active_since is not None and now - self.active_since >= ACTIVE_HOLD:
            return False, True  # sitting and plainly active, chatting say: alright
        if responded and self.awaiting:
            self.awaiting, self.next_check_in = False, now + REPEAT_CHECK_IN * self.factor

        check_in_after, cap, window = self._times(wind_chill)
        if self.alert_at is None:
            no_response = self.awaiting and self.check_in_at is not None and now - self.check_in_at >= window
            if now - self.started >= cap or no_response:
                self.alert_at = now
        check_in = False
        if self.alert_at is None:
            first = self.check_in_at is None and now - self.started >= check_in_after
            repeat = not self.awaiting and self.next_check_in is not None and now >= self.next_check_in
            if first or repeat:
                check_in, self.check_in_at, self.awaiting, self.next_check_in = True, now, True, None
        self.score = max(self.score, self._progress(now, check_in_after, cap, window))
        return check_in, False

    def _progress(self, now: datetime, check_in_after: timedelta, cap: timedelta, window: timedelta) -> float:
        if self.alert_at is not None:
            return 100.0
        if self.check_in_at is None:
            return CHECK_IN_SCORE * min((now - self.started) / check_in_after, 1.0)
        deadline = self.started + cap
        if self.awaiting:
            deadline = min(deadline, self.check_in_at + window)
        span = deadline - self.check_in_at
        share = 1.0 if span <= timedelta(0) else min((now - self.check_in_at) / span, 1.0)
        return CHECK_IN_SCORE + (PATROL_SCORE - CHECK_IN_SCORE) * share
