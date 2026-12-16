"""Reading Tampere's Ambient Weather out of saved FMI replies."""

from datetime import UTC, datetime
from pathlib import Path

import pytest

from yovahti.fmi import parse_fmi
from yovahti.weather import Weather

FMI = Path(__file__).parent / "fmi"


def test_normal_reply_gives_the_latest_reading_with_its_time():
    reading = parse_fmi((FMI / "normal.xml").read_text())
    assert reading == (
        Weather(temp_c=-0.1, wind_ms=5.0, wind_dir_deg=211.0),
        datetime(2026, 12, 15, 23, 40, tzinfo=UTC),
    )


def test_nan_in_the_latest_values_falls_back_to_the_latest_complete_reading():
    reading = parse_fmi((FMI / "latest_nan.xml").read_text())
    assert reading == (
        Weather(temp_c=-0.1, wind_ms=5.1, wind_dir_deg=210.0),
        datetime(2026, 12, 15, 23, 30, tzinfo=UTC),
    )


@pytest.mark.parametrize(
    "text",
    ["", "not xml <", '<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0"/>', "<html>503</html>"],
)
def test_empty_or_malformed_reply_gives_no_reading(text):
    assert parse_fmi(text) is None
