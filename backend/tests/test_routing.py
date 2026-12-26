from itertools import pairwise

import httpx
import pytest

from planner.domain.alternatives import doubles_back, shared_fraction, via_points
from planner.domain.geometry import Path, miles_between, offset, simplify
from planner.errors import NoRoadError, UpstreamError
from planner.services import routing
from planner.services.routing import (
    RouteSet,
    Stretch,
    build_path,
    find_routes,
    name_routes,
    road_name,
)

ORIGIN, DESTINATION = (40.0, -105.0), (40.0, -103.0)  # 106 miles apart


def line(*points, hours=2.0):
    miles = [0.0]
    for a, b in pairwise(points):
        miles.append(miles[-1] + miles_between(a, b))
    return Path(list(points), miles, [hours * 3600 * m / miles[-1] for m in miles])


DIRECT = line(ORIGIN, DESTINATION)
NORTH = line(ORIGIN, (40.4, -104.0), DESTINATION, hours=2.4)
SOUTH = line(ORIGIN, (39.6, -104.0), DESTINATION, hours=2.5)
SPUR = line(ORIGIN, (40.0, -104.0), (40.5, -104.0), (40.0, -104.0), DESTINATION, hours=3)


class FakeEngine:
    """Offers fixed routes, then one fixed answer for each added waypoint. Raises any error."""

    def __init__(self, offered, detours=(), truck_profile=True):
        self.offered, self.detours, self.asked = offered, list(detours), 0
        self.truck_profile = truck_profile

    def routes(self, origin, destination, via=None):
        if via is None:
            return self.offered
        self.asked += 1
        if not self.detours:
            return []
        answer = self.detours.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return [answer]


@pytest.fixture(autouse=True)
def every_waypoint_is_on_a_highway(monkeypatch):
    monkeypatch.setattr(routing, "_waypoints", lambda *trip: (via_points(trip[1]), True))


def three_routes(engine):
    return routing._three_routes(engine, ORIGIN, DESTINATION)


def test_three_offered_routes_need_no_detour():
    engine = FakeEngine([DIRECT, NORTH, SOUTH])
    assert three_routes(engine) == RouteSet([DIRECT, NORTH, SOUTH], True, 0)
    assert engine.asked == 0


def test_near_copies_are_replaced_by_a_real_alternative():
    copy = line(ORIGIN, (40.0, -104.0), DESTINATION, hours=2.1)
    found = three_routes(FakeEngine([DIRECT, copy, NORTH], [copy, SPUR, SOUTH]))
    assert found.paths == [DIRECT, NORTH, SOUTH]
    assert found.detours == 1


def test_a_detour_over_twice_as_long_is_not_an_option():
    crawl = line(ORIGIN, (39.6, -104.0), DESTINATION, hours=4.1)
    assert len(three_routes(FakeEngine([DIRECT, NORTH], [crawl])).paths) == 2


def test_fewer_than_three_roads_is_reported_not_hidden():
    engine = FakeEngine([DIRECT])
    assert three_routes(engine).paths == [DIRECT]
    assert engine.asked == routing.MAX_DETOUR_CALLS


def test_mostly_different_routes_are_preferred_to_quicker_similar_ones():
    # Shares its first 60%, so it is quicker than SOUTH but less of a choice.
    similar = line(ORIGIN, (40.0, -103.8), (40.2, -103.4), DESTINATION, hours=2.1)
    assert 0.5 < shared_fraction(similar, DIRECT) < 0.8
    assert three_routes(FakeEngine([DIRECT, similar, NORTH], [SOUTH])).paths == [
        DIRECT,
        NORTH,
        SOUTH,
    ]
    # With nothing better around, it is still an option.
    assert three_routes(FakeEngine([DIRECT, similar, NORTH])).paths == [DIRECT, similar, NORTH]


def test_waypoints_are_tried_quickest_first(monkeypatch):
    slow, quick, far = (39.5, -104.0), (39.6, -104.0), (39.7, -104.0)
    # Minutes from and to: origin, slow, quick, far, destination. Direct takes 80.
    table = [[0, 90, 50, 100, 80], *([0, 0, 0, 0, onward] for onward in (60, 40, 100, 0))]

    def reply(body):
        monkeypatch.setattr(routing, "send_request", lambda *a, **k: httpx.Response(200, json=body))
        return routing._quickest_first(ORIGIN, [slow, quick, far], DESTINATION)

    assert reply({"durations": table}) == [quick, slow]
    table[0][2] = None  # no road leads there
    assert reply({"durations": table}) == [slow]


def test_waypoints_survive_failed_lookups_and_say_so(monkeypatch):
    monkeypatch.undo()
    monkeypatch.setattr(routing, "send_request", lambda *a, **k: httpx.Response(403, text="<html>"))
    assert routing._waypoints(ORIGIN, DIRECT, DESTINATION) == (via_points(DIRECT), False)


def test_a_waypoint_on_a_route_already_seen_is_skipped(monkeypatch):
    on_north, aside = NORTH.at_mile(40)[0], (39.6, -104.0)
    monkeypatch.setattr(routing, "_waypoints", lambda *trip: ([on_north, aside], True))
    engine = FakeEngine([DIRECT, NORTH], [SOUTH])
    assert three_routes(engine).paths == [DIRECT, NORTH, SOUTH]
    assert engine.asked == 1


def test_overlap_and_doubling_back():
    assert shared_fraction(DIRECT, DIRECT) == 1
    assert shared_fraction(DIRECT, NORTH) < 0.1
    assert doubles_back(SPUR)
    assert not doubles_back(NORTH)


def test_via_points_sit_either_side_of_the_middle():
    first, second, *_ = via_points(DIRECT)
    assert (first[0] - 40) * (second[0] - 40) < 0
    assert miles_between(first, (40.0, -104.0)) == pytest.approx(10.6, abs=0.5)


def test_a_failing_service_is_not_asked_for_more_detours():
    engine = FakeEngine([DIRECT], [UpstreamError("busy", "wait"), NORTH])
    assert three_routes(engine) == RouteSet([DIRECT], True, 0, settled=False)
    assert engine.asked == 1


def test_streets_too_close_to_measure_still_count_on_a_short_trip():
    near = [line(ORIGIN, (40 + i / 200, -104.98), (40, -104.96), hours=0.1 + i) for i in range(3)]
    assert three_routes(FakeEngine(near)).paths == near


def test_no_offered_route_means_no_road():
    with pytest.raises(NoRoadError):
        three_routes(FakeEngine([]))


@pytest.mark.parametrize("stretches", [[], [Stretch([ORIGIN, ORIGIN], 0, 0, "")]])
def test_a_route_without_any_road_is_unreadable(stretches):
    with pytest.raises(ValueError):
        build_path(stretches)


@pytest.mark.parametrize("engine", [routing.Valhalla(34), routing.Osrm()])
@pytest.mark.parametrize("status", [200, 403])
def test_an_unreadable_answer_is_the_services_failure(monkeypatch, engine, status):
    page = httpx.Response(status, text="<html>Down for maintenance</html>")
    monkeypatch.setattr(routing, "send_request", lambda *a, **k: page)
    with pytest.raises(UpstreamError) as error:
        engine.routes(ORIGIN, DESTINATION)
    assert error.value.code == "bad_answer"


def test_osrm_routes_are_read_in_miles_and_seconds(monkeypatch):
    # The worked example from the polyline format's documentation, read with 6 decimal places.
    step = {"geometry": "_p~iF~ps|U_ulLnnqC_mqNvxq`@", "distance": 160_934.4, "duration": 7200}
    body = {"routes": [{"legs": [{"steps": [step | {"ref": "I 80; US 30", "name": "Freeway"}]}]}]}
    monkeypatch.setattr(routing, "send_request", lambda *a, **k: httpx.Response(200, json=body))
    [path] = routing.Osrm().routes(ORIGIN, DESTINATION)
    assert path.points == [(3.85, -12.02), (4.07, -12.095), (4.3252, -12.6453)]
    assert path.total_miles == pytest.approx(100)
    assert path.driving_seconds == pytest.approx(7200)
    assert path.road_at(50) == "I-80"


@pytest.mark.parametrize(
    ("problem", "kept_seconds"),
    [
        (UpstreamError("x", "down"), routing.UNSETTLED_SECONDS),
        (NoRoadError("x", "none"), routing.CACHE_SECONDS),
    ],
)
def test_the_second_service_takes_over(monkeypatch, problem, kept_seconds):
    def fail(tonnes):
        raise problem

    kept = []
    monkeypatch.setattr(routing.cache, "set", lambda key, found, seconds: kept.append(seconds))
    monkeypatch.setattr(routing, "Valhalla", fail)
    monkeypatch.setattr(routing, "Osrm", lambda: FakeEngine([DIRECT, NORTH, SOUTH], (), False))
    assert not find_routes(ORIGIN, DESTINATION, 40_000).truck_profile
    assert kept == [kept_seconds]


def test_trips_over_the_truck_limit_go_straight_to_the_second_service(monkeypatch):
    engine = FakeEngine([DIRECT, NORTH, SOUTH])
    monkeypatch.setattr(routing, "Osrm", lambda: engine)
    # The offline test client would raise if Valhalla were called.
    find_routes((40.7, -74.0), (34.05, -118.24), 40_000)


def test_build_path_keeps_each_stretch_at_its_own_speed():
    path = build_path(
        [
            Stretch([(40, -100), (40, -99.9)], 5, 1200, "Main Street"),
            Stretch([(40, -99.9), (40, -99.5), (40, -99.1)], 45, 2400, "I-80"),
            Stretch([(40, -99.1)], 0, 30, ""),
        ]
    )
    assert path.total_miles == 50
    assert path.at_mile(5)[1] == 1200
    assert path.at_mile(27.5)[1] == pytest.approx(2400, abs=5)
    assert (path.road_at(2), path.road_at(30)) == ("Main Street", "I-80")


@pytest.mark.parametrize(
    ("names", "expected"),
    [
        (["US 40", "I 70"], "I-70"),
        (["WY 210", "Happy Jack Road"], "WY-210"),
        (["1", "Trans-Canada Highway"], "Trans-Canada Highway"),
        (["CN 3", "Crowsnest Highway"], "BC-3"),
        (["Main Street"], "Main Street"),
        ([], ""),
    ],
)
def test_road_names(names, expected):
    assert road_name(names) == expected


def test_routes_are_named_by_what_sets_them_apart():
    a = Path(DIRECT.points, [0, 100], [0, 1], [(0, "I-70"), (60, "US-6"), (95, "Main Street")])
    b = Path(DIRECT.points, [0, 100], [0, 1], [(0, "I-70"), (60, "CO-9")])
    assert name_routes([a, b]) == ["I-70 / US-6", "I-70 / CO-9"]
    c = Path(DIRECT.points, [0, 100], [0, 1], [(0, "I-70"), (97, "CO-9")])
    d = Path(DIRECT.points, [0, 100], [0, 1], [(0, "I-70"), (97, "US-6")])
    assert name_routes([c, d]) == ["I-70 / CO-9", "I-70 / US-6"]
    assert name_routes([a, a]) == ["I-70, option 1", "I-70, option 2"]
    assert name_routes([DIRECT]) == ["Local roads"]


def test_simplify_keeps_the_shape():
    points = [(40 + 0.0001 * (i % 2), -100 + i * 0.01) for i in range(100)] + [(41, -99)]
    light = simplify(points, 0.03)
    assert light[0] == points[0] and light[-1] == points[-1]
    assert len(light) == 3


def test_offset_goes_the_right_way():
    east = offset((40, -100), 90, 53)
    assert east == (pytest.approx(40), pytest.approx(-99, abs=0.01))
