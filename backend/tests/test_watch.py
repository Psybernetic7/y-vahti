"""The one-line LiveState summary that `python -m yovahti.watch` prints each tick."""

import json

from yovahti.export_schemas import SCHEMAS_DIR
from yovahti.watch import summary

EXAMPLE = json.loads((SCHEMAS_DIR / "examples" / "live-state.json").read_text(encoding="utf-8"))


def test_a_line_shows_the_weather_and_every_incident():
    assert summary(EXAMPLE) == (
        "02:18:05 fixed -15.2°C 6.4m/s from 200° map v3"
        " | trk_7f3a POLE_04 PATROL_ALERT 88 IMMOBILE -24.8°C"
        " | trk_91c0 POLE_07 CHECK_IN 46 WANDERING -22.1°C → Taxi rank, Hämeenkatu"
    )


def test_live_weather_shows_when_it_was_observed_and_a_quiet_square_says_so():
    state = {**EXAMPLE, "weather_mode": "live", "weather_observed_at": "2026-12-15T02:10:00Z", "active_incidents": []}
    assert summary(state) == "02:18:05 live (02:10) -15.2°C 6.4m/s from 200° map v3 | no incidents"
