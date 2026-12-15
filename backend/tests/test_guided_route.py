"""Guided Routes: opening hours, the planner, and the engine lighting the way."""

import math
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pyproj import Transformer

from yovahti.contracts import Concern, LightMode, ScenarioName, SensorEvent, Stage
from yovahti.engine import Engine
from yovahti.poles import Pole, load_poles
from yovahti.routing import Building, RoutePlanner, load_buildings
from yovahti.scenarios import ScenarioSource
from yovahti.warm_places import WarmPlace, helsinki, is_open, load_warm_places, parse_hours
from yovahti.weather import Weather

T0 = datetime(2025, 12, 13, 1, 0, tzinfo=UTC)  # Saturday 03:00 in Tampere
COLD = Weather(temp_c=-15.2, wind_ms=6.4, wind_dir_deg=200)
_to_wgs = Transformer.from_crs(3067, 4326, always_xy=True)
E0, N0 = 327560.0, 6822580.0


def pole(name, de, dn):
    return Pole(name, E0 + de, N0 + dn)


def place(name, de, dn, hours="24/7"):
    return WarmPlace(name, "kiosk", E0 + de, N0 + dn, hours)


def box(de0, dn0, de1, dn1):
    ring = [(de0, dn0), (de1, dn0), (de1, dn1), (de0, dn1), (de0, dn0)]
    return Building([[(E0 + de, N0 + dn) for de, dn in ring]])


def local(day, hour, minute=0):
    """A winter time in Tampere: 1 December 2025 was a Monday."""
    return datetime(2025, 12, day, hour, minute, tzinfo=UTC) - timedelta(hours=2)


# --- opening hours -------------------------------------------------------------


def test_helsinki_time_changes_on_the_last_sundays_of_march_and_october():
    def hour(*when):
        return helsinki(datetime(*when, tzinfo=UTC)).hour

    assert hour(2026, 3, 29, 0, 59) == 2 and hour(2026, 3, 29, 1, 0) == 4
    assert hour(2026, 10, 25, 0, 59) == 3 and hour(2026, 10, 25, 1, 0) == 3
    assert hour(2026, 1, 1, 12) == 14 and hour(2026, 7, 1, 12) == 15


@pytest.mark.parametrize(
    ("hours", "now", "expected"),
    [
        ("24/7", local(1, 4), True),
        ("Mo-Su 17:00-05:00", local(1, 4, 59), True),
        ("Mo-Su 17:00-05:00", local(1, 5), False),
        ("PH,Mo-Su 17:00-05:00", local(3, 23), True),
        ("Mo-Th 10:00-23:00, Fr 10:00-06:00, Su 10:30-22:00", local(6, 5), True),  # Friday night
        ("Mo-Th 10:00-23:00, Fr 10:00-06:00, Su 10:30-22:00", local(6, 7), False),
        ("Mo-Th 10:00-23:00, Fr 10:00-06:00, Su 10:30-22:00", local(5, 5), False),  # Thursday night
        ("Su 20:00-02:00", local(1, 1), True),  # Sunday runs into Monday
        ("Fr-Mo 10:00-12:00", local(7, 11), True),  # a day range over the weekend
        ("Mo-Fr 07:00-21:00; Fr 07:00-22:00", local(5, 21, 30), True),  # the later rule replaces
        ("Mo-Fr 07:00-22:00; Fr 07:00-21:00", local(5, 21, 30), False),
        ("Mo-Su 10:00-24:00", local(1, 23, 59), True),
        (None, local(1, 12), False),
        ("", local(1, 12), False),
        ("Mo-Fr 08:00-sunset", local(1, 12), False),
        ("Mo-Su 10:00-23:00; Dec 24 off", local(1, 12), False),
    ],
)
def test_is_open(hours, now, expected):
    assert is_open(place("X", 0, 0, hours), now) is expected


def test_all_hours_in_the_warm_places_file_are_understood():
    places = load_warm_places()
    assert places and all(p.opening_hours is None or parse_hours(p.opening_hours) for p in places)


# --- planner -------------------------------------------------------------------

LINE = [pole("A", 0, 0), pole("B", 20, 0), pole("C", 40, 0), pole("D", 60, 0)]


def test_route_takes_short_hops_to_the_nearest_warm_place():
    planner = RoutePlanner(LINE, [place("Near", 70, 0), place("Far", 110, 0)], [])
    route = planner.plan("A", T0)
    assert route.place.name == "Near" and route.pole_ids == ("A", "B", "C", "D")


def test_a_closed_warm_place_is_not_chosen():
    closed, unknown = place("Closed", 70, 0, "Mo-Su 10:00-18:00"), place("Unknown", 70, 5, None)
    planner = RoutePlanner(LINE, [closed, unknown, place("Open", 110, 0)], [])
    assert planner.plan("A", T0).place.name == "Open"
    assert RoutePlanner(LINE, [closed, unknown], []).plan("A", T0) is None


def test_a_hop_through_a_building_is_refused():
    poles = [pole("A", 0, 0), pole("B", 40, 0), pole("ROUND", 20, 30)]
    kiosk = place("Kiosk", 60, 0)
    assert RoutePlanner(poles, [kiosk], [], max_hop_m=45).plan("A", T0).pole_ids == ("A", "B")
    wall = box(15, -10, 25, 10)
    assert RoutePlanner(poles, [kiosk], [wall], max_hop_m=45).plan("A", T0).pole_ids == ("A", "ROUND", "B")
    assert RoutePlanner(poles[:2], [kiosk], [wall], max_hop_m=45).plan("A", T0) is None


def test_the_final_leg_enters_a_building_only_at_the_warm_place():
    poles = [pole("FRONT", 0, 0), pole("BACK", 60, 0)]
    inside = place("Shop", 20, 0)
    house = box(10, -20, 50, 20)  # the shop is 10 m in from the front, 30 m from the back
    planner = RoutePlanner(poles, [inside], [house])
    assert planner.plan("FRONT", T0).pole_ids == ("FRONT",)
    assert planner.plan("BACK", T0) is None


def test_nearly_equal_warm_places_do_not_take_turns():
    west, east = place("West", -20, 0), place("East", 62, 0)
    planner = RoutePlanner([pole("A", 0, 0), pole("B", 40, 0)], [west, east], [])
    assert planner.plan("A", T0).place == west
    assert planner.plan("B", T0).place == east
    middle = RoutePlanner([pole("M", 20, 0)], [place("West", 0, 0), place("East", 41, 0)], [])
    assert middle.plan("M", T0).place.name == "West"
    assert middle.plan("M", T0, keep=place("East", 41, 0)).place.name == "East"


def test_real_poles_are_connected_around_the_buildings():
    poles = load_poles()
    planner = RoutePlanner(poles, load_warm_places(), load_buildings())
    reached, _ = planner._search("POLE_32")
    assert {p.pole_id for p in poles} - reached.keys() == {"POLE_03", "POLE_17"}


# --- engine --------------------------------------------------------------------


class Walk:
    """Drives an engine with one body, one Detection a second, recording every LiveState."""

    def __init__(self, poles, places, buildings=()):
        self.engine = Engine(COLD, poles=poles, planner=RoutePlanner(poles, places, list(buildings)))
        self.t = T0
        self.states = []

    def step(self, *bodies):
        self.t += timedelta(seconds=1)
        for sid, de, dn, posture, motion in bodies:
            lon, lat = _to_wgs.transform(E0 + de, N0 + dn)
            det = dict(sensor_track_id=sid, lon=lon, lat=lat, posture=posture, motion_level=motion)
            event = SensorEvent(pole_id="A", timestamp=self.t, source="test", detections=[det])
            self.engine.ingest(event, self.t)
        self.states.append(self.engine.step(self.t))
        return self.states[-1]

    def circle(self, de, dn, seconds, *others):
        for s in range(seconds):
            state = self.step(("w", de + 6 * math.cos(s / 6), dn + 6 * math.sin(s / 6), "walking", 0.5), *others)
        return state


def lights(state, mode):
    return [c.pole_id for c in state.light_commands if c.mode == mode]


SPREAD = [pole("A", 0, 0), pole("B", 40, 0), pole("C", 80, 0), pole("D", 0, 60)]
KIOSK = place("Kiosk", 120, 0)


def test_a_wandering_track_gets_a_route_and_pulsing_poles():
    walk = Walk(SPREAD, [KIOSK])
    state = walk.circle(0, 0, 18 * 60)
    (incident,) = state.active_incidents
    assert incident.concern == Concern.WANDERING and incident.stage != Stage.NORMAL
    assert incident.guided_route.warm_place_name == "Kiosk"
    assert incident.guided_route.pole_ids == ["A", "B", "C"]
    assert "Guiding to Kiosk." in incident.recommended_action
    assert lights(state, LightMode.STEADY) == ["A"]  # the Pole at the Track stays the check-in light
    assert lights(state, LightMode.PULSE_GUIDE) == ["B", "C"]
    assert all(c.pulse_hz <= 2 for c in state.light_commands if c.mode == LightMode.PULSE_GUIDE)
    for s in walk.states:  # no route before there is an Incident
        assert bool(s.active_incidents) == any(i.guided_route for i in s.active_incidents)


def test_an_immobile_track_gets_no_route():
    walk = Walk(SPREAD, [KIOSK])
    for _ in range(8 * 60):
        state = walk.step(("a", 0, 0, "lying", 0.03))
    assert state.active_incidents[0].concern == Concern.IMMOBILE
    assert state.active_incidents[0].guided_route is None
    assert lights(state, LightMode.PULSE_GUIDE) == []


def test_no_open_warm_place_means_no_route():
    state = Walk(SPREAD, [place("Closed", 120, 0, None)]).circle(0, 0, 18 * 60)
    assert state.active_incidents and state.active_incidents[0].guided_route is None
    assert lights(state, LightMode.PULSE_GUIDE) == []


def test_the_route_is_replanned_after_straying_and_does_not_flicker():
    walk = Walk(SPREAD, [KIOSK])
    assert walk.circle(0, 0, 18 * 60).active_incidents[0].guided_route.pole_ids == ["A", "B", "C"]
    for s in range(60):  # strays north, away from the route
        state = walk.step(("w", 6, s, "walking", 0.5))
    assert state.active_incidents[0].guided_route.pole_ids[0] == "D"
    before = len(walk.states)
    for s in range(60):  # back and forth over the line halfway between A and D
        walk.step(("w", 0, 30 + (s % 2) - 0.5, "walking", 0.5))
    routes = [s.active_incidents[0].guided_route.pole_ids for s in walk.states[before:]]
    assert all(r == routes[0] for r in routes)


def test_following_the_lights_keeps_the_route_until_the_warm_place():
    walk = Walk(SPREAD, [KIOSK])
    state = walk.circle(0, 0, 12 * 60)
    assert state.active_incidents[0].stage == Stage.CHECK_IN  # only just: any recovery would soon end it
    for half_m in range(12, 211):  # slowly, 0.5 m/s, straight along the lights
        state = walk.step(("w", half_m / 2, 0, "walking", 0.6))
        route = state.active_incidents[0].guided_route
        if 45 < half_m / 2 < 55:
            assert route.pole_ids == ["B", "C"]  # A is behind them
        assert (route is None) == (half_m / 2 >= 105)  # 15 m from the Kiosk counts as reaching it
    for _ in range(12 * 60):
        state = walk.step(("w", 105, 0, "standing", 0.4))
    assert state.active_incidents == []


def test_the_route_ends_when_the_track_leaves_the_square():
    walk = Walk(SPREAD, [KIOSK])
    walk.circle(0, 0, 18 * 60)
    for s in range(80):
        state = walk.step(("w", 6 - s, 0, "walking", 0.6))
    assert all(i.guided_route is None for i in state.active_incidents)


def test_a_check_in_light_wins_over_guiding():
    walk = Walk(SPREAD, [KIOSK])
    state = walk.circle(0, 0, 18 * 60, ("b", 40, 3, "lying", 0.03))
    urgent, guided = state.active_incidents
    assert urgent.nearest_pole_id == "B" and guided.guided_route.pole_ids == ["A", "B", "C"]
    assert sorted(lights(state, LightMode.STEADY)) == ["A", "B"]
    assert lights(state, LightMode.PULSE_GUIDE) == ["C"]


def test_lost_wanderer_is_guided_around_the_real_square():
    poles = load_poles()
    engine = Engine(COLD, poles=poles, planner=RoutePlanner(poles, load_warm_places(), load_buildings()))
    source = ScenarioSource(poles)
    source.start(ScenarioName.LOST_WANDERER, T0)
    for s in range(20 * 60):
        now = T0 + timedelta(seconds=s)
        for t, ev in source.events_until(now):
            engine.ingest(ev, t)
        state = engine.step(now)
    (incident,) = state.active_incidents
    assert incident.guided_route is not None
    assert set(incident.guided_route.pole_ids) <= {p.pole_id for p in poles}


def test_warm_places_endpoint():
    from yovahti.app import app

    with TestClient(app) as client:
        features = client.get("/api/warm-places").json()["features"]
    assert len(features) == len(load_warm_places())
    assert {"name", "kind", "opening_hours", "source", "e", "n"} <= features[0]["properties"].keys()
