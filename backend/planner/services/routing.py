"""Three genuinely different routes from free, keyless routing services.

Valhalla's truck profile is the first choice: it knows the truck's weight, height and speed.
Its public server refuses trips over 1,500 km, so longer trips, and trips it cannot answer,
use OSRM's car profile instead. One plan never mixes the two, because their travel
times are not comparable.
"""

import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

from django.core.cache import cache

from planner.domain.alternatives import doubles_back, is_distinct, passes_near, via_points
from planner.domain.geometry import Path, Point, miles_between
from planner.errors import NoRoadError, UpstreamError
from planner.services.http import request_json
from planner.services.polyline import decode

VALHALLA = "https://valhalla1.openstreetmap.de"
OSRM = "https://router.project-osrm.org"
MIN_GAP = 1.05  # both servers ask for at most one request a second

WANTED = 3
VALHALLA_MAX_MILES = 900  # its limit is 1,500 km (932 miles) in a straight line
MAX_SHARED = 0.8  # a route must have at least a fifth of its miles to itself
MAX_SLOWDOWN = 2.0  # and take at most twice as long as the fastest
MAX_DETOUR_CALLS = 6  # each costs about a second at the servers' allowed pace

EMPTY_TRUCK_LB = 33_000  # typical tractor and empty trailer
LB_PER_TONNE = 2204.62
TRUCK_TOP_SPEED_KPH = 105  # 65 mph, a common fleet limit
CACHE_SECONDS = 24 * 3600


@dataclass(frozen=True)
class RouteSet:
    paths: list[Path]  # fastest first
    truck_profile: bool  # False when only car routing could answer
    detours: int  # how many came from an added waypoint


def find_routes(origin: Point, destination: Point, load_lb: float) -> RouteSet:
    gross_tonnes = round((EMPTY_TRUCK_LB + load_lb) / LB_PER_TONNE)
    key = f"routes:{origin}:{destination}:{gross_tonnes}".replace(" ", "")
    if (found := cache.get(key)) is None:
        found = _find_routes(origin, destination, gross_tonnes)
        cache.set(key, found, CACHE_SECONDS)
    return found


def _find_routes(origin: Point, destination: Point, gross_tonnes: int) -> RouteSet:
    if miles_between(origin, destination) <= VALHALLA_MAX_MILES:
        try:
            return _three_routes(Valhalla(gross_tonnes), origin, destination)
        except UpstreamError, NoRoadError:
            pass  # the second service may still know a way; it also confirms when none exists
    return _three_routes(Osrm(), origin, destination)


def _three_routes(engine: Valhalla | Osrm, origin: Point, destination: Point) -> RouteSet:
    """Take the engine's own alternatives, then steer through waypoints until there are three."""
    offered = engine.alternatives(origin, destination)
    chosen = offered[:1]
    for path in offered[1:]:
        if is_distinct(path, chosen, MAX_SHARED):
            chosen.append(path)
    chosen = chosen[:WANTED]

    detours = 0
    if len(chosen) < WANTED:
        fastest = min(chosen, key=lambda path: path.driving_seconds)
        seen, calls = list(chosen), 0
        for via in _main_roads_near(via_points(fastest)):
            if len(chosen) == WANTED or calls == MAX_DETOUR_CALLS:
                break
            if any(passes_near(path, via) for path in seen):
                continue  # it would only lead back to a route we have already seen
            calls += 1
            try:
                path = engine.through(origin, via, destination)
            except NoRoadError, UpstreamError:
                continue  # an extra option is not worth failing the whole plan
            seen.append(path)
            if (
                path.driving_seconds <= MAX_SLOWDOWN * fastest.driving_seconds
                and not doubles_back(path)
                and is_distinct(path, chosen, MAX_SHARED)
            ):
                chosen.append(path)
                detours += 1
    chosen.sort(key=lambda path: path.driving_seconds)
    return RouteSet(chosen, engine.truck_profile, detours)


class Valhalla:
    truck_profile = True

    def __init__(self, gross_tonnes: int):
        self.truck = {"weight": gross_tonnes, "top_speed": TRUCK_TOP_SPEED_KPH}

    def alternatives(self, origin: Point, destination: Point) -> list[Path]:
        return self._route([_location(origin), _location(destination)], alternates=WANTED - 1)

    def through(self, origin: Point, via: Point, destination: Point) -> Path:
        return self._route(
            [_location(origin), {**_location(via), "type": "through"}, _location(destination)]
        )[0]

    def _route(self, locations: list[dict], alternates: int = 0) -> list[Path]:
        body = {
            "locations": locations,
            "costing": "truck",
            "costing_options": {"truck": self.truck},
            "alternates": alternates,
            "units": "miles",
        }
        response = request_json(
            "The routing service", "POST", f"{VALHALLA}/route", MIN_GAP, json=body
        )
        answer = response.json()
        if response.status_code != 200:
            raise _no_road()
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

    def alternatives(self, origin: Point, destination: Point) -> list[Path]:
        return self._route([origin, destination], {"alternatives": WANTED})

    def through(self, origin: Point, via: Point, destination: Point) -> Path:
        return self._route([origin, via, destination], {"continue_straight": "true"})[0]

    def _route(self, points: list[Point], options: dict) -> list[Path]:
        coordinates = ";".join(f"{lon:.5f},{lat:.5f}" for lat, lon in points)
        response = request_json(
            "The routing service",
            "GET",
            f"{OSRM}/route/v1/driving/{coordinates}",
            MIN_GAP,
            params={"overview": "false", "steps": "true", "geometries": "polyline6", **options},
        )
        if response.status_code != 200:
            raise _no_road()
        return [build_path(self._stretches(route)) for route in response.json()["routes"]]

    @staticmethod
    def _stretches(route: dict) -> Iterable[Stretch]:
        for leg in route["legs"]:
            for step in leg["steps"]:
                names = [*step.get("ref", "").split("; "), step.get("name", "")]
                yield Stretch(
                    decode(step["geometry"]),
                    step["distance"] / 1609.344,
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
        gaps = [
            miles_between(a, b) for a, b in zip(stretch.points, stretch.points[1:], strict=False)
        ]
        drawn = sum(gaps)
        if stretch.road and (not roads or roads[-1][1] != stretch.road):
            roads.append((mile, stretch.road))
        if not points:
            points, miles, seconds = [stretch.points[0]], [0.0], [0.0]
        done = 0.0
        for point, gap in zip(stretch.points[1:], gaps, strict=True):
            done += gap
            share = done / drawn if drawn else 1.0
            points.append(point)
            miles.append(mile + stretch.miles * share)
            seconds.append(second + stretch.seconds * share)
        mile += stretch.miles
        second += stretch.seconds
    return Path(points, miles, seconds, roads)


_NUMBERED_ROAD = re.compile(r"^([A-Z]{1,3})[ -]?(\d+[A-Z]?)\b")


def road_name(names: list[str]) -> str:
    """The name a driver would use: a road number if there is one, interstates first."""
    numbered = [f"{m[1]}-{m[2]}" for name in names if (m := _NUMBERED_ROAD.match(name))]
    for prefix in ("I-", "US-"):
        for name in numbered:
            if name.startswith(prefix):
                return name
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
        both = f"{main} / {marker}" if marker and own[marker] > 1 else main
        short.append(both if both != main and own[marker] > 0.05 * sum(mine.values()) else main)
        long.append(both)
    # A second road too short to mention still helps when two names would be the same.
    names = [long[i] if short.count(name) > 1 else name for i, name in enumerate(short)]
    return [f"{n}, option {i}" if names.count(n) > 1 else n for i, n in enumerate(names, 1)]


def _miles_by_road(path: Path) -> dict[str, float]:
    miles: dict[str, float] = defaultdict(float)
    ends = [start for start, _ in path.roads[1:]] + [path.total_miles]
    for (start, road), end in zip(path.roads, ends, strict=True):
        miles[road] += end - start
    return dict(miles)


def _location(point: Point) -> dict:
    return {"lat": point[0], "lon": point[1]}


def _main_roads_near(points: list[Point]) -> list[Point]:
    """Move each point to the nearest highway, in one call, so no detour uses a farm track.

    Points with no highway within 35 km are dropped. If the lookup fails, they are used as is.
    """
    places = [{**_location(p), "search_filter": {"min_road_class": "primary"}} for p in points]
    body = {"locations": places, "costing": "truck", "verbose": False}
    try:
        response = request_json(
            "The routing service", "POST", f"{VALHALLA}/locate", MIN_GAP, json=body
        )
        found = [place["edges"][0] for place in response.json() if place.get("edges")]
        return [(edge["correlated_lat"], edge["correlated_lon"]) for edge in found]
    except UpstreamError, LookupError, TypeError, AttributeError:
        return points


def _no_road() -> NoRoadError:
    return NoRoadError(
        "no_road", "There is no road route between these two places. Check both.", "destination"
    )
