"""Engine clocks (ADR 0001). The engine never reads the wall clock; the runner asks a Clock.

Replay needs no clock at all: it calls `Engine.step(t)` with its own simulated times.
"""

from datetime import UTC, datetime, timedelta
from time import monotonic
from typing import Protocol


class Clock(Protocol):
    def now(self) -> datetime: ...


class RealClock:
    def now(self) -> datetime:
        return datetime.now(UTC)


class ScaledClock:
    """Engine time starts at `start` and runs `speed` times faster than the wall clock."""

    def __init__(self, start: datetime, speed: float = 1.0) -> None:
        self._origin_engine = start
        self._origin_wall = monotonic()
        self._speed = speed

    @property
    def speed(self) -> float:
        return self._speed

    def set_speed(self, speed: float) -> None:
        """Change speed without making engine time jump (the demo's speed slider)."""
        self._origin_engine = self.now()
        self._origin_wall = monotonic()
        self._speed = speed

    def set_time(self, target: datetime) -> None:
        """Jump engine time to `target` without changing speed (the Time-of-Day ruler)."""
        self._origin_engine = target
        self._origin_wall = monotonic()

    def now(self) -> datetime:
        return self._origin_engine + timedelta(seconds=(monotonic() - self._origin_wall) * self._speed)
