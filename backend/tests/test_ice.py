"""The ice banner: FMI's warnings feed, the road station, our refreeze rule, the two levels, the holds and stale
sources; and the cold snap that drives the demo."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from yovahti import forecast as fc
from yovahti.contracts import IceBanner, IceLevel, IceSourceState
from yovahti.engine import Engine
from yovahti.forecast import ShelterCache, cold_snap, forecast, weather_at
from yovahti.ice import (
    Fetched,
    IceWatch,
    PedestrianWarning,
    RoadReading,
    parse_cap_feed,
    parse_road_station,
    refreeze_at,
)
from yovahti.weather import ForecastStep, Weather

ICE = Path(__file__).parent / "ice"
CAP = (ICE / "cap_pedestrian.xml").read_text(encoding="utf-8")
ROAD = (ICE / "road_4064.json").read_text(encoding="utf-8")
ONSET = datetime(2026, 12, 16, 10, tzinfo=UTC)  # Wed 12:00 in Helsinki
EXPIRES = datetime(2026, 12, 17, 19, tzinfo=UTC)  # Thu 21:00
T0 = datetime(2026, 12, 16, 18, tzinfo=UTC)
WARNING = PedestrianWarning(ONSET, EXPIRES, "Yellow pedestrian weather warning")


def road(
    surface=(-0.6, -0.4), water=(0.33, 0.19), ice=(0.0, 0.0), friction=(0.7, 0.75), warnings=(), conditions=None
) -> RoadReading:
    """The saved reply of 16 Dec 2026 by default: wet and salty at -0.6 °C, no ice, friction 0.7."""
    surface_words = ["Wet and salty"] if conditions is None else list(conditions)
    return RoadReading(T0, list(surface), list(water), list(ice), list(friction), list(warnings), surface_words)


def said(banner: IceBanner, level: IceLevel) -> list[str]:
    return [r.text for r in banner.reasons if r.level is level]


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


def test_an_fmi_warning_in_effect_is_a_regional_notice_until_its_end_plus_the_hold():
    now = ONSET + timedelta(hours=1)
    banner = IceWatch().banner(now, Fetched([WARNING], now), None, None, None)
    assert banner.level is IceLevel.REGIONAL
    assert said(banner, IceLevel.REGIONAL) == ["FMI pedestrian warning for Pirkanmaa until Thu 21:00"]
    assert said(banner, IceLevel.LOCAL) == []
    assert banner.since == ONSET and banner.until == EXPIRES + timedelta(hours=3)
    assert banner.sources[0].state is IceSourceState.ACTIVE


def test_a_warning_for_later_does_not_raise_it_yet():
    now = ONSET - timedelta(hours=2)
    banner = IceWatch().banner(now, Fetched([WARNING], now), None, None, None)
    assert banner.level is IceLevel.NONE and banner.sources[0].state is IceSourceState.CLEAR
    assert banner.sources[0].values["from"] == "Wed 12:00"


@pytest.mark.parametrize(
    ("reading", "level"),
    [
        (road(), IceLevel.REGIONAL),  # the saved reply: wet and salted at -0.6 °C, no ice
        (road(surface=(0.5, 0.8), ice=(0.2, 0.0)), IceLevel.LOCAL),  # ice, even above zero
        (road(friction=(0.3, 0.75)), IceLevel.LOCAL),  # clearly low friction on one sensor
        (road(friction=(0.35, 0.4)), IceLevel.REGIONAL),  # lowish, but not clearly low: wet only
        (road(warnings=["Frost warning"]), IceLevel.LOCAL),  # the station's own warning means frost
        (road(conditions=["Icy"]), IceLevel.LOCAL),  # its surface words say ice
        (road(water=(0.0, 0.0)), IceLevel.NONE),  # dry at -0.6 °C
        (road(surface=(0.4, 0.6)), IceLevel.NONE),  # wet above zero
    ],
)
def test_real_ice_at_the_road_is_local_and_a_wet_salted_road_below_zero_only_regional(reading, level):
    banner = IceWatch().banner(T0, None, Fetched(reading, T0), None, None)
    assert banner.level is level
    assert len(banner.reasons) == (0 if level is IceLevel.NONE else 1)
    assert all(r.level is level for r in banner.reasons)


def test_the_saved_road_reply_reads_as_wet_and_salted_not_ice():
    reading = parse_road_station(ROAD)
    assert reading is not None
    banner = IceWatch().banner(T0, None, Fetched(reading, T0), None, None)
    assert said(banner, IceLevel.REGIONAL) == ["Wet salted road at Rautaharkko at −0.6 °C, no ice seen"]


def test_a_dry_road_never_clears_a_warning():
    banner = IceWatch().banner(ONSET, Fetched([WARNING], ONSET), Fetched(road(water=(0, 0)), ONSET), None, None)
    assert banner.level is IceLevel.REGIONAL


def test_our_refreeze_rule_is_local_and_shows_above_a_regional_warning():
    now = ONSET + timedelta(hours=1)
    banner = IceWatch().banner(now, Fetched([WARNING], now), None, now + timedelta(hours=2), now)
    assert banner.level is IceLevel.LOCAL
    assert said(banner, IceLevel.LOCAL) == [
        "Refreeze expected around Wed 15:00: the air falls through +1 °C after a wet spell"
    ]
    assert said(banner, IceLevel.REGIONAL) == ["FMI pedestrian warning for Pirkanmaa until Thu 21:00"]
    assert banner.until is None  # the rule gives no end


def test_the_banner_holds_three_hours_after_the_last_reason_ends():
    watch = IceWatch()
    assert watch.banner(T0, None, Fetched(road(ice=(0.1, 0.0)), T0), None, None).level is IceLevel.LOCAL
    later = T0 + timedelta(hours=2, minutes=50)
    held = watch.banner(later, None, Fetched(road(water=(0, 0)), later), None, None)
    assert held.level is IceLevel.LOCAL and held.until == T0 + timedelta(hours=3)
    assert said(held, IceLevel.LOCAL)[0].startswith("Held until")
    gone = T0 + timedelta(hours=3, minutes=10)
    assert watch.banner(gone, None, Fetched(road(water=(0, 0)), gone), None, None).level is IceLevel.NONE


def test_each_level_holds_on_its_own():
    watch = IceWatch()
    watch.banner(T0, None, Fetched(road(ice=(0.1, 0.0)), T0), None, None)  # local
    watch.banner(T0, None, Fetched(road(), T0), None, None)  # and now regional too, wet without ice
    later = T0 + timedelta(hours=2, minutes=50)
    held = watch.banner(later, None, Fetched(road(water=(0, 0)), later), None, None)
    assert held.level is IceLevel.LOCAL
    assert [r.level for r in held.reasons] == [IceLevel.LOCAL, IceLevel.REGIONAL]  # both held
    # A regional reason later on starts the regional hold again, but never brings the banner back
    regional_again = T0 + timedelta(hours=3, minutes=10)
    banner = watch.banner(regional_again, None, Fetched(road(), regional_again), None, None)
    assert banner.level is IceLevel.REGIONAL and banner.since == T0
    assert said(banner, IceLevel.LOCAL) == []


def test_a_warning_that_just_ended_still_holds_the_regional_notice():
    now = EXPIRES + timedelta(hours=1)
    banner = IceWatch().banner(now, Fetched([WARNING], now), None, None, None)
    assert banner.level is IceLevel.REGIONAL and banner.until == EXPIRES + timedelta(hours=3)


def test_stale_sources_show_as_unknown_and_raise_nothing():
    now = ONSET + timedelta(hours=5)
    fed, read = now - timedelta(hours=2, minutes=1), now - timedelta(minutes=31)
    banner = IceWatch().banner(now, Fetched([WARNING], fed), Fetched(road(), read), None, now - timedelta(hours=4))
    assert banner.level is IceLevel.NONE and banner.reasons == []
    assert [s.state for s in banner.sources] == [IceSourceState.UNKNOWN] * 3
    assert banner.sources[0].fetched_at == fed  # still says when it was last read


def test_nothing_read_yet_is_unknown_not_clear():
    banner = IceWatch().banner(T0, None, None, None, None)
    assert banner.level is IceLevel.NONE and all(s.state is IceSourceState.UNKNOWN for s in banner.sources)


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
    assert banner.level is IceLevel.LOCAL and banner.sources[2].values["refreeze_at"] == "Wed 22:00"  # T0 + 2 h


def test_reset_ends_the_cold_snap_and_the_hold():
    engine = Engine(Weather(-15.2, 6.4, 200.0))
    engine.start_cold_snap(T0)
    engine.ice_banner(T0, None, None, engine.forecast_scenario or [], T0, scenario=True)
    engine.reset()
    assert engine.forecast_scenario is None and engine.ice.local.last_reason_at is None


def test_the_scenario_goes_through_the_same_forecast_code(no_offset):
    steps = cold_snap(T0)
    assert forecast(steps, ShelterCache(None, [], []), T0, hours=13).hours[12].worst_wind_chill_c < -30


def test_the_cold_snap_weather_follows_its_hours_between_them_and_holds_the_last_one():
    steps = cold_snap(T0)
    assert weather_at(steps, T0) == Weather(1.5, 4.0, 180.0)
    # Half way through the fall, between hours 6 and 7: half of -21.5 °C, 5 m/s and 90° on from the start
    assert weather_at(steps, T0 + timedelta(hours=6, minutes=30)) == Weather(-9.2, 6.5, 225)
    assert weather_at(steps, T0 + timedelta(hours=12)) == Weather(-20.0, 9.0, 270)
    assert weather_at(steps, T0 + timedelta(hours=40)) == Weather(-20.0, 9.0, 270)
    assert weather_at([], T0) is None


def test_the_wind_turns_the_short_way_round_between_hours():
    steps = [
        ForecastStep(T0, Weather(0.0, 1.0, 350.0), None, None, None, None),
        ForecastStep(T0 + timedelta(hours=1), Weather(0.0, 1.0, 10.0), None, None, None, None),
    ]
    assert weather_at(steps, T0 + timedelta(minutes=30)) == Weather(0.0, 1.0, 0)


def test_the_cold_snap_gets_no_source_correction_so_its_first_hour_is_its_own_weather(monkeypatch):
    monkeypatch.setattr(fc, "TEMP_OFFSET_C", -0.4)
    monkeypatch.setattr(fc, "WIND_RATIO", 0.5)
    engine = Engine(Weather(-15.2, 6.4, 200.0))
    engine.start_cold_snap(T0)
    assert engine.cold_snap_weather(T0) == Weather(1.5, 4.0, 180.0)
    result = engine.cold_map_forecast(engine.forecast_scenario or [], T0, scenario=True)
    assert result.hours[0].weather.temp_c == 1.5 and result.hours[0].weather.wind_ms == 4.0
    assert result.assumptions.temp_offset_c == 0.0 and result.assumptions.wind_ratio == 1.0
    real = engine.cold_map_forecast(engine.forecast_scenario or [], T0, scenario=False)
    assert real.hours[0].weather.temp_c == 1.1 and real.assumptions.temp_offset_c == -0.4


def test_no_cold_snap_no_cold_snap_weather():
    assert Engine(Weather(-15.2, 6.4, 200.0)).cold_snap_weather(T0) is None
