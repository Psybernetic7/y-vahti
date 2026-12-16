"""The ice banner: FMI's warnings feed, the road station, our refreeze rule, the hold and stale sources."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from yovahti import forecast as fc
from yovahti.contracts import IceSourceState
from yovahti.engine import Engine
from yovahti.forecast import ShelterCache, cold_snap, forecast
from yovahti.ice import (
    Fetched,
    IceWatch,
    PedestrianWarning,
    RoadReading,
    parse_cap_feed,
    parse_road_station,
    refreeze_at,
)
from yovahti.weather import Weather

ICE = Path(__file__).parent / "ice"
CAP = (ICE / "cap_pedestrian.xml").read_text(encoding="utf-8")
ROAD = (ICE / "road_4064.json").read_text(encoding="utf-8")
ONSET = datetime(2026, 12, 16, 10, tzinfo=UTC)  # Wed 12:00 in Helsinki
EXPIRES = datetime(2026, 12, 17, 19, tzinfo=UTC)  # Thu 21:00
T0 = datetime(2026, 12, 16, 18, tzinfo=UTC)
WARNING = PedestrianWarning(ONSET, EXPIRES, "Yellow pedestrian weather warning")


def road(surface=(-0.6, -0.4), water=(0.33, 0.19), ice=(0.0, 0.0)) -> RoadReading:
    return RoadReading(T0, list(surface), list(water), list(ice), [0.7, 0.75], [], ["Wet and salty"])


def hours(*temps_and_rain: tuple[float, float]) -> list[tuple[datetime, float, float | None]]:
    return [(T0 + timedelta(hours=h), t, mm) for h, (t, mm) in enumerate(temps_and_rain)]


# --- FMI's warnings feed --------------------------------------------------------


def test_the_feed_gives_the_pedestrian_warning_for_pirkanmaa_with_its_times_and_english_headline():
    assert parse_cap_feed(CAP) == [
        PedestrianWarning(
            ONSET,
            EXPIRES,
            "Yellow pedestrian weather warning: The southern and western parts of the country, Wed 12.00 - Thu 21.00",
        )
    ]


def test_a_pedestrian_warning_for_another_region_is_not_ours():
    assert parse_cap_feed(CAP.replace("<value>FI-11</value>", "<value>FI-99</value>")) == []


def test_a_cancelled_warning_is_not_in_effect():
    pedestrian_entry = CAP.index("pedestrianSafety")
    msg_type = CAP.rindex("<msgType>Update</msgType>", 0, pedestrian_entry)
    cancelled = CAP[:msg_type] + "<msgType>Cancel</msgType>" + CAP[msg_type + len("<msgType>Update</msgType>") :]
    assert parse_cap_feed(cancelled) == []


@pytest.mark.parametrize("text", ["", "not xml <", "<html>503</html>"])
def test_an_unreadable_feed_gives_nothing_rather_than_no_warnings(text):
    assert parse_cap_feed(text) is None


# --- The road station -----------------------------------------------------------


def test_the_road_station_gives_its_surface_water_ice_and_friction():
    assert parse_road_station(ROAD) == RoadReading(
        measured_at=datetime(2026, 12, 16, 7, 51, 12, tzinfo=UTC),
        surface_c=[-0.6, -0.4],
        water_mm=[0.33, 0.19],
        ice_mm=[0.0, 0.0],
        friction=[0.7, 0.75],
        warnings=[],
        conditions=["Probably moist and salty", "Wet and salty"],
    )


@pytest.mark.parametrize("text", ["", "{}", '{"sensorValues": []}', "[1]"])
def test_a_road_reply_without_a_surface_temperature_gives_nothing(text):
    assert parse_road_station(text) is None


# --- Our refreeze rule ----------------------------------------------------------


def test_the_rule_fires_when_the_air_falls_through_plus_one_after_rain():
    assert refreeze_at(hours((1.5, 0.8), (1.4, 0.0), (0.2, 0.0)), T0) == T0 + timedelta(hours=2)


def test_three_mild_hours_count_as_a_wet_spell_too():
    assert refreeze_at(hours((2.0, 0.0), (2.0, 0.0), (1.5, 0.0), (0.5, 0.0)), T0) == T0 + timedelta(hours=3)


def test_one_dry_mild_hour_before_the_fall_is_no_wet_spell():
    assert refreeze_at(hours((0.0, 0.0), (1.5, 0.0), (0.5, 0.0)), T0) is None


def test_a_fall_more_than_12_hours_ahead_does_not_fire_yet():
    steps = hours(*[(1.5, 0.8)] * 14, (0.0, 0.0))
    assert refreeze_at(steps, T0) is None
    assert refreeze_at(steps, T0 + timedelta(hours=3)) == T0 + timedelta(hours=14)


# --- The banner -----------------------------------------------------------------


def test_an_fmi_warning_in_effect_raises_the_banner_until_its_end_plus_the_hold():
    now = ONSET + timedelta(hours=1)
    banner = IceWatch().banner(now, Fetched([WARNING], now), None, None, None)
    assert banner.active and banner.reasons == ["FMI pedestrian warning for Pirkanmaa until Thu 21:00"]
    assert banner.until == EXPIRES + timedelta(hours=3)
    assert banner.sources[0].state is IceSourceState.ACTIVE


def test_a_warning_for_later_does_not_raise_it_yet():
    now = ONSET - timedelta(hours=2)
    banner = IceWatch().banner(now, Fetched([WARNING], now), None, None, None)
    assert not banner.active and banner.sources[0].state is IceSourceState.CLEAR
    assert banner.sources[0].values["from"] == "Wed 12:00"


@pytest.mark.parametrize(
    ("reading", "active"),
    [
        (road(), True),  # wet at -0.6 °C
        (road(surface=(0.5, 0.8), ice=(0.2, 0.0)), True),  # ice, even above zero
        (road(water=(0.0, 0.0)), False),  # dry at -0.6 °C
        (road(surface=(0.4, 0.6)), False),  # wet above zero
    ],
)
def test_the_road_raises_it_on_ice_or_a_wet_surface_at_or_below_zero(reading, active):
    banner = IceWatch().banner(T0, None, Fetched(reading, T0), None, None)
    assert banner.active is active


def test_a_dry_road_never_clears_a_warning():
    banner = IceWatch().banner(ONSET, Fetched([WARNING], ONSET), Fetched(road(water=(0, 0)), ONSET), None, None)
    assert banner.active


def test_the_banner_holds_three_hours_after_the_last_reason_ends():
    watch = IceWatch()
    assert watch.banner(T0, None, Fetched(road(), T0), None, None).active
    later = T0 + timedelta(hours=2, minutes=50)
    held = watch.banner(later, None, Fetched(road(water=(0, 0)), later), None, None)
    assert held.active and held.until == T0 + timedelta(hours=3) and held.reasons[0].startswith("Held until")
    gone = T0 + timedelta(hours=3, minutes=10)
    assert not watch.banner(gone, None, Fetched(road(water=(0, 0)), gone), None, None).active


def test_a_warning_that_just_ended_still_holds_the_banner():
    now = EXPIRES + timedelta(hours=1)
    banner = IceWatch().banner(now, Fetched([WARNING], now), None, None, None)
    assert banner.active and banner.until == EXPIRES + timedelta(hours=3)


def test_stale_sources_show_as_unknown_and_raise_nothing():
    now = ONSET + timedelta(hours=5)
    fed, read = now - timedelta(hours=2, minutes=1), now - timedelta(minutes=31)
    banner = IceWatch().banner(now, Fetched([WARNING], fed), Fetched(road(), read), None, now - timedelta(hours=4))
    assert not banner.active
    assert [s.state for s in banner.sources] == [IceSourceState.UNKNOWN] * 3
    assert banner.sources[0].fetched_at == fed  # still says when it was last read


def test_nothing_read_yet_is_unknown_not_clear():
    banner = IceWatch().banner(T0, None, None, None, None)
    assert not banner.active and all(s.state is IceSourceState.UNKNOWN for s in banner.sources)


# --- The cold snap --------------------------------------------------------------


@pytest.fixture
def no_offset(monkeypatch):
    monkeypatch.setattr(fc, "TEMP_OFFSET_C", 0.0)


def test_the_cold_snap_is_mild_and_wet_then_falls_to_minus_20_as_the_wind_turns_west_and_rises(no_offset):
    steps = cold_snap(T0)
    assert [s.weather for s in steps[:2]] == [Weather(1.5, 4.0, 180.0)] * 2
    assert steps[0].precipitation_mm == steps[1].precipitation_mm == 0.8 and steps[2].precipitation_mm == 0.0
    assert steps[12].weather == Weather(-20.0, 9.0, 270.0)
    assert all(a.weather.temp_c >= b.weather.temp_c for a, b in zip(steps, steps[1:], strict=False))


def test_the_cold_snap_brings_a_refreeze_at_hour_2_and_flagged_cold_hours_later():
    engine = Engine(Weather(-15.2, 6.4, 200.0))
    engine.start_cold_snap(T0)
    steps = engine.forecast_scenario
    assert steps is not None
    result = engine.cold_map_forecast(steps, T0, hours=13, fetched_at=T0, scenario=True)
    assert result.scenario and "not a real forecast" in result.source
    flagged = [h.time for h in result.hours if h.flagged]
    assert not result.hours[0].flagged and flagged and flagged == [h.time for h in result.hours if h.time >= flagged[0]]
    banner = engine.ice_banner(T0, None, None, steps, T0, scenario=True)
    assert banner.active and banner.sources[2].values["refreeze_at"] == "Wed 22:00"  # T0 + 2 h, in Helsinki


def test_reset_ends_the_cold_snap_and_the_hold():
    engine = Engine(Weather(-15.2, 6.4, 200.0))
    engine.start_cold_snap(T0)
    engine.ice_banner(T0, None, None, engine.forecast_scenario or [], T0, scenario=True)
    engine.reset()
    assert engine.forecast_scenario is None and engine.ice.last_reason_at is None


def test_the_scenario_goes_through_the_same_forecast_code(no_offset):
    steps = cold_snap(T0)
    assert forecast(steps, ShelterCache(None, [], []), T0, hours=13).hours[12].worst_wind_chill_c < -30
