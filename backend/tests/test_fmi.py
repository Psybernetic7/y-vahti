"""Reading Tampere's Ambient Weather and its forecast out of saved FMI replies."""

from datetime import UTC, datetime
from pathlib import Path

import pytest

from yovahti.fmi import parse_fmi, parse_fmi_forecast
from yovahti.weather import ForecastStep, Weather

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


def test_forecast_reply_gives_every_hour_in_time_order_with_its_extra_values():
    forecast = parse_fmi_forecast((FMI / "forecast_normal.xml").read_text())
    assert [step.time for step in forecast] == [datetime(2026, 12, 16, h, tzinfo=UTC) for h in (8, 9, 10, 11)]
    assert forecast[0] == ForecastStep(
        time=datetime(2026, 12, 16, 8, tzinfo=UTC),
        weather=Weather(temp_c=0.18, wind_ms=4.0, wind_dir_deg=199.0),
        precipitation_mm=0.0,
        dew_point_c=-0.25,
        humidity_pct=96.9,
        cloud_cover_pct=95.7,
    )
    assert forecast[3].weather == Weather(temp_c=0.32, wind_ms=4.7, wind_dir_deg=185.0)


def test_forecast_hours_without_temperature_or_wind_are_left_out():
    forecast = parse_fmi_forecast((FMI / "forecast_nan.xml").read_text())  # 09:00 lacks temperature, 11:00 wind
    assert [step.time.hour for step in forecast] == [8, 10]
    assert forecast[1].weather == Weather(temp_c=0.31, wind_ms=4.3, wind_dir_deg=186.0)


def test_a_missing_extra_value_is_none_and_keeps_the_hour():
    text = (
        (FMI / "forecast_normal.xml")
        .read_text()
        .replace(
            "<BsWfs:ParameterValue>95.7</BsWfs:ParameterValue>", "<BsWfs:ParameterValue>NaN</BsWfs:ParameterValue>"
        )
    )
    first = parse_fmi_forecast(text)[0]
    assert first.cloud_cover_pct is None and first.humidity_pct == 96.9


@pytest.mark.parametrize(
    "text",
    ["", "not xml <", '<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0"/>', "<html>503</html>"],
)
def test_empty_or_malformed_forecast_reply_gives_no_hours(text):
    assert parse_fmi_forecast(text) == []


def test_an_observation_reply_is_no_forecast():
    assert parse_fmi_forecast((FMI / "normal.xml").read_text()) == []
