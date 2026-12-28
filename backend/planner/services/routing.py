"""Three genuinely different routes from free, keyless routing services.

Valhalla's truck profile is the first choice: it knows the truck's weight, height and speed.
Its public server refuses trips over 1,500 km, so longer trips, and trips it cannot answer,
use OSRM's car profile instead. One plan never mixes the two, because their travel
times are not comparable.
"""

import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from itertools import accumulate, pairwise
from operator import attrgetter
from threading import Lock
from weakref import WeakValueDictionary

from django.core.cache import caches

from planner.domain.alternatives import (
    doubles_back,
    forget_layouts,
    passes_near,
    shared_fraction,
    via_points,
)
from planner.domain.geometry import Path, Point, miles_between, simplify
from planner.errors import NoRoadError, UpstreamError
from planner.services.http import reading, send_request
from planner.services.polyline import decode

SERVICE = "The routing service"
VALHALLA = "https://valhalla1.openstreetmap.de"
OSRM = "https://router.project-osrm.org"
MIN_GAP = 1.05  # both servers ask for at most one request a second

WANTED = 3
VALHALLA_MAX_MILES = 900  # its limit is 1,500 km (932 miles) in a straight line
MOSTLY_DIFFERENT = 0.5  # we look for routes that share at most half their miles...
PARTLY_DIFFERENT = 0.8  # ...and accept this much only when there are not three of those
MAX_SLOWDOWN = 2.0  # and take at most twice as long as the fastest
SHORT_TRIP_MILES = 5
MAX_DETOUR_CALLS = 6  # each costs about a second at the servers' allowed pace

EMPTY_TRUCK_LB = 33_000  # typical tractor and empty trailer
LB_PER_TONNE = 2204.62
TRUCK_TOP_SPEED_KPH = 105  # 65 mph, a common fleet limit
CACHE_SECONDS = 7 * 24 * 3600  # roads change slowly
UNSETTLED_SECONDS = 5 * 60  # long enough for the heatmap that follows the plan
cache = caches["routes"]
_searches: WeakValueDictionary[str, Lock] = WeakValueDictionary()
FASTEST_FIRST = attrgetter("driving_seconds")
METERS_PER_MILE = 1609.344
LINE_TOLERANCE_MILES = 0.03  # 50 metres, invisible at the zooms a trip is viewed at


@dataclass(frozen=True)
class RouteSet:
    paths: list[Path]  # fastest first
    truck_profile: bool  # False when only car routing could answer
    detours: int  # how many came from an added waypoint
    settled: bool = True  # False when a service failed on the way
    lines: list[list[Point]] = field(default_factory=list)  # each path, light enough to send


def first_look(origin: Point, destination: Point) -> tuple[float, list[Point]]:
    """Miles and a rough line of the usual road, from the service that answers in half a second."""
    with reading(SERVICE):
        address = f"{OSRM}/route/v1/driving/{_lon_lats([origin, destination])}"
        shape = {"overview": "simplified", "geometries": "polyline6"}
        response = send_request(SERVICE, "GET", address, MIN_GAP, params=shape)
        if response.status_code == 400:
            raise _no_road()
        [road] = response.json()["routes"]
        return road["distance"] / METERS_PER_MILE, decode(road["geometry"])


def find_routes(origin: Point, destination: Point, load_lb: float) -> RouteSet:
    gross_tonnes = round((EMPTY_TRUCK_LB + load_lb) / LB_PER_TONNE)
    key = f"routes:{origin}:{destination}:{gross_tonnes}".replace(" ", "")
    # A trip that is still being edited comes in with one departure after another. They share
    # one search, because every call to the routing service costs a second.
    with _searches.setdefault(key, Lock()):
        if (found := cache.get(key)) is None:
            found = _find_routes(origin, destination, gross_tonnes)
            lines = [simplify(path.points, LINE_TOLERANCE_MILES) for path in found.paths]
            found = replace(found, lines=lines)
            cache.set(key, found, CACHE_SECONDS if found.settled else UNSETTLED_SECONDS)
    return found


def _find_routes(origin: Point, destination: Point, gross_tonnes: int) -> RouteSet:
    settled = True
    if miles_between(origin, destination) <= VALHALLA_MAX_MILES:
        try:
            return _three_routes(Valhalla(gross_tonnes), origin, destination)
        except UpstreamError:
            settled = False
        except NoRoadError:
            pass  # the second service may still know a way; it also confirms when none exists
    found = _three_routes(Osrm(), origin, destination)
    return replace(found, settled=settled and found.settled)


def _three_routes(engine: Valhalla | Osrm, origin: Point, destination: Point) -> RouteSet:
    """Take the engine's own alternatives, then steer through highways to one side for more.

    We look for three routes that mostly use different roads. If the area does not have them,
    we settle for routes that at least have a fifth of their miles to themselves.
    """
    offered = engine.routes(origin, destination)
    if not offered:
        raise _no_road()
    fastest = min(offered, key=FASTEST_FIRST)
    chosen = _choose(offered, [], MOSTLY_DIFFERENT)
    waypoints, settled = [], True
    if len(chosen) < WANTED:
        waypoints, settled = _waypoints(origin, fastest, destination)

    seen, options = list(offered), list(offered)
    slowest = MAX_SLOWDOWN * fastest.driving_seconds
    calls = 0
    for via in waypoints:
        if len(chosen) == WANTED or calls == MAX_DETOUR_CALLS:
            break
        if any(passes_near(path, via) for path in seen):
            continue  # it would only lead back to a route we have already seen
        calls += 1
        try:
            found = engine.routes(origin, destination, via)
        except UpstreamError:
            settled = False
            break  # it is down or busy: asking again only adds waiting
        seen += found
        options += [p for p in found if p.driving_seconds <= slowest and not doubles_back(p)]
        chosen = _choose(options, [], MOSTLY_DIFFERENT)

    chosen = _choose(options, chosen, PARTLY_DIFFERENT)
    if fastest.total_miles < SHORT_TRIP_MILES:
        chosen = _choose(offered, chosen, 1)  # too short for the overlap measure
    forget_layouts()

    detours = sum(path not in offered for path in chosen)
    return RouteSet(chosen, engine.truck_profile, detours, settled)


def _choose(options: list[Path], chosen: list[Path], max_shared: float) -> list[Path]:
    """Add the quickest options that differ enough from the ones already chosen."""
    chosen = list(chosen)
    for path in sorted(options, key=FASTEST_FIRST):
        if len(chosen) == WANTED:
            break
        if path not in chosen and all(shared_fraction(path, c) <= max_shared for c in chosen):
            chosen.append(path)
    return sorted(chosen, key=FASTEST_FIRST)


class Valhalla:
    truck_profile = True

    def __init__(self, gross_tonnes: int):
        self.truck = {"weight": gross_tonnes, "top_speed": TRUCK_TOP_SPEED_KPH}

    @reading(SERVICE)
    def routes(self, origin: Point, destination: Point, via: Point | None = None) -> list[Path]:
        """Up to three routes, or the one that leads through `via`. Empty if there is no road."""
        locations = [_location(origin), _location(destination)]
        if via:
            locations.insert(1, {**_location(via), "type": "through"})
        body = {
            "locations": locations,
            "costing": "truck",
            "costing_options": {"truck": self.truck},
            "alternates": 0 if via else WANTED - 1,
            "units": "miles",
        }
        response = send_request(SERVICE, "POST", f"{VALHALLA}/route", MIN_GAP, json=body)
        if response.status_code == 400:
            return []
        answer = response.json()
        trips = [answer["trip"], *(extra["trip"] for extra in answer.get("alternates", []))]
        return [build_path(self._stretches(trip)) for trip in trips]

    @staticmethod
    def _stretches(trip: dict) -> Iterable[Stretch]:
        for leg in trip["legs"]:
            points = decode(leg["shape"])
            for step in leg["maneuvers"]:
                yield Stretch(
                    points[step["begin_shape_index"] : step["end_shape_index"] + 1],
                    step["length"],
                    step["time"],
                    road_name(step.get("street_names", [])),
                )


class Osrm:
    truck_profile = False

    @reading(SERVICE)
    def routes(self, origin: Point, destination: Point, via: Point | None = None) -> list[Path]:
        stops = [origin, via, destination] if via else [origin, destination]
        mode = {"continue_straight": "true"} if via else {"alternatives": WANTED}
        response = send_request(
            SERVICE,
            "GET",
            f"{OSRM}/route/v1/driving/{_lon_lats(stops)}",
            MIN_GAP,
            params={"overview": "false", "steps": "true", "geometries": "polyline6", **mode},
        )
        if response.status_code == 400:
            return []
        return [build_path(self._stretches(route)) for route in response.json()["routes"]]

    @staticmethod
    def _stretches(route: dict) -> Iterable[Stretch]:
        for leg in route["legs"]:
            for step in leg["steps"]:
                names = [*step.get("ref", "").split("; "), step.get("name", "")]
                yield Stretch(
                    decode(step["geometry"]),
                    step["distance"] / METERS_PER_MILE,
                    step["duration"],
                    road_name(names),
                )


@dataclass(frozen=True)
class Stretch:
    """One instruction's worth of road, as either service reports it."""

    points: list[Point]
    miles: float
    seconds: float
    road: str


def build_path(stretches: Iterable[Stretch]) -> Path:
    """Join stretches into one line, keeping the service's own miles and seconds for each.

    Timing every stretch separately matters: 20 miles of city street must not be given the
    average speed of a 600 mile trip.
    """
    points: list[Point] = []
    miles, seconds = [], []
    roads: list[tuple[float, str]] = []
    mile = second = 0.0
    for stretch in stretches:
        gaps = [miles_between(a, b) for a, b in pairwise(stretch.points)]
        drawn = sum(gaps)
        if stretch.road and (not roads or roads[-1][1] != stretch.road):
            roads.append((mile, stretch.road))
        if not points:
            points, miles, seconds = [stretch.points[0]], [0.0], [0.0]
        for point, done in zip(stretch.points[1:], accumulate(gaps), strict=True):
            share = done / drawn if drawn else 1.0
            points.append(point)
            miles.append(mile + stretch.miles * share)
            seconds.append(second + stretch.seconds * share)
        mile += stretch.miles
        second += stretch.seconds
    if not mile:
        raise ValueError("a route without any road")
    return Path(points, miles, seconds, roads)


_NUMBERED_ROAD = re.compile(r"^([A-Z]{1,3})[ -]?(\d+[A-Z]?)\b")
# OpenStreetMap files these British Columbia highways under codes no road sign shows.
_SIGNED_AS = {"CN": "BC", "YH": "BC", "TCH": "BC"}


def road_name(names: list[str]) -> str:
    """The name a driver would use: a road number if there is one, interstates first."""
    matches = [match for name in names if (match := _NUMBERED_ROAD.match(name))]
    numbered = [f"{_SIGNED_AS.get(m[1], m[1])}-{m[2]}" for m in matches]
    numbered.sort(key=lambda road: (not road.startswith("I-"), not road.startswith("US-")))
    named = [name for name in names if name and not name.isdigit()]
    return next(iter(numbered + named), "")


def name_routes(paths: list[Path]) -> list[str]:
    """Name each route by its longest road and the road that sets it apart from the others."""
    usage = [_miles_by_road(path) for path in paths]
    short, long = [], []
    for i, mine in enumerate(usage):
        others = usage[:i] + usage[i + 1 :]
        # Miles on each road beyond what any other route drives on it.
        own = {
            road: miles - max((other.get(road, 0) for other in others), default=0)
            for road, miles in mine.items()
        }
        main = max(mine, key=mine.get, default="Local roads")
        marker = max((road for road in own if road != main), key=own.get, default=None)
        apart = own.get(marker, 0)
        long.append(f"{main} / {marker}" if apart > 1 else main)
        short.append(long[i] if apart > 0.05 * sum(mine.values()) else main)
    # A second road too short to mention still helps when two names would be the same.
    names = [long[i] if short.count(name) > 1 else name for i, name in enumerate(short)]
    return [f"{n}, option {i}" if names.count(n) > 1 else n for i, n in enumerate(names, 1)]


def _miles_by_road(path: Path) -> dict[str, float]:
    miles: dict[str, float] = defaultdict(float)
    for (start, road), (end, _) in pairwise([*path.roads, (path.total_miles, "")]):
        miles[road] += end - start
    return miles


def _no_road() -> NoRoadError:
    message = "There is no road route between these two places. Check both."
    return NoRoadError("no_road", message, "destination")


def _location(point: Point) -> dict:
    return {"lat": point[0], "lon": point[1]}


def _lon_lats(points: list[Point]) -> str:
    return ";".join(f"{lon:.5f},{lat:.5f}" for lat, lon in points)


def _waypoints(origin: Point, fastest: Path, destination: Point) -> tuple[list[Point], bool]:
    """Highway points to either side of the fastest route, the quickest to go through first.

    Both lookups only improve the points, so a failed one is skipped. False says one failed.
    """
    points, settled = via_points(fastest), True
    for improve in (_on_highways, lambda found: _quickest_first(origin, found, destination)):
        try:
            points = improve(points)
        except UpstreamError:
            settled = False
    return points, settled


@reading(SERVICE)
def _on_highways(points: list[Point]) -> list[Point]:
    """Move each point to the nearest highway, in one call, so no detour uses a farm track.

    Points with no highway within 35 km are dropped.
    """
    places = [{**_location(p), "search_filter": {"min_road_class": "primary"}} for p in points]
    body = {"locations": places, "costing": "truck", "verbose": False}
    response = send_request(SERVICE, "POST", f"{VALHALLA}/locate", MIN_GAP, json=body)
    found = [place["edges"][0] for place in response.json() if place.get("edges")]
    return [(edge["correlated_lat"], edge["correlated_lon"]) for edge in found]


@reading(SERVICE)
def _quickest_first(origin: Point, points: list[Point], destination: Point) -> list[Point]:
    """Order waypoints by rough driving time, in one call, and drop those far out of the way.

    OSRM has a free time table and Valhalla's covers short trips only. Its car times decide
    only what to try first; the routes and their times come from the plan's own engine.
    """
    stops = _lon_lats([origin, *points, destination])
    response = send_request(SERVICE, "GET", f"{OSRM}/table/v1/driving/{stops}", MIN_GAP)
    times = response.json()["durations"]
    legs = {point: (times[0][i], times[i][-1]) for i, point in enumerate(points, 1)}
    through = {point: sum(pair) for point, pair in legs.items() if None not in pair}
    limit = MAX_SLOWDOWN * times[0][-1]
    return sorted((point for point in through if through[point] <= limit), key=through.get)
