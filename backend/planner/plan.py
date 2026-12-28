"""Turn a trip into scored routes and a recommendation. This is the main flow of the app."""

from dataclasses import dataclass
from datetime import datetime
from itertools import chain
from time import time
from zoneinfo import ZoneInfo

from planner.domain.corridor import Corridor, build_corridor
from planner.domain.geometry import Path, Point, miles_between
from planner.domain.recommend import Recommendation, RouteScore, recommend, score
from planner.domain.risk import Assessment, Weather, assess, severity
from planner.domain.schedule import (
    HOUR,
    Checkpoint,
    Stop,
    driving_done,
    place_checkpoints,
    rest_stops,
)
from planner.errors import PlanError, UpstreamError
from planner.services.places import Place
from planner.services.routing import RouteSet, find_routes, name_routes
from planner.services.weather import forecast_end, get_forecasts, place_key

ROUTE_IDS = "ABC"
INTERVALS = (10, 25, 50)
MAX_WEATHER_LOOKUPS = 350  # with the heatmap's 250 at most, one trip fits in 600 a minute
MAX_DAYS_AHEAD = 10  # leaves room for a long trip inside the 16 day forecast
PAST_GRACE_SECONDS = 15 * 60  # an answer to "now" is given again for up to 10 minutes
MIN_TRIP_MILES = 1
LATER_HOURS = 24
HEATMAP_HOURS = 48


@dataclass(frozen=True)
class Trip:
    origin: Place
    destination: Place
    departure: float  # UTC seconds
    load_lb: float
    interval_miles: int
    solo_driver: bool


@dataclass(frozen=True)
class ScoredCheckpoint:
    checkpoint: Checkpoint
    eta: float
    weather: Weather
    risk: Assessment


@dataclass(frozen=True)
class PlannedRoute:
    name: str
    path: Path
    stops: list[Stop]
    checkpoints: list[ScoredCheckpoint]
    score: RouteScore


@dataclass(frozen=True)
class LaterDeparture:
    departure: float
    route_index: int


@dataclass(frozen=True)
class Plan:
    trip: Trip
    routes: list[PlannedRoute]
    recommendation: Recommendation
    later: LaterDeparture | None
    interval_miles: int  # can be wider than asked for, see `_checkpoints_within_allowance`
    route_set: RouteSet


@dataclass(frozen=True)
class Heatmap:
    corridor: Corridor
    times: range  # UTC seconds of each frame, on the hour
    frames: list[list[dict[str, float]]]  # per node, the severity of each layer at each time


def parse_departure(text: str | None, origin: Place, now: float | None = None) -> float:
    """Departure as UTC seconds. Text is wall-clock time at the origin; None means now.

    When clocks spring forward, a time that does not exist moves an hour later. When they
    fall back, a time that happens twice means the first one.
    """
    now = time() if now is None else now
    if text is None:
        return now
    local = datetime.fromisoformat(text)
    if local.tzinfo is None:
        local = local.replace(tzinfo=ZoneInfo(origin.timezone))
    departure = local.timestamp()
    if departure < now - PAST_GRACE_SECONDS:
        clock = datetime.fromtimestamp(now, ZoneInfo(origin.timezone))
        raise PlanError(
            "departure_past",
            f"That time has passed. It is {clock:%a %b %-d, %-I:%M %p} at the origin.",
            "departure",
        )
    # A later departure that we suggest ourselves must pass too.
    if departure > now + (MAX_DAYS_AHEAD * 24 + LATER_HOURS) * HOUR:
        raise PlanError(
            "departure_too_far",
            f"Hourly forecasts only support departures in the next {MAX_DAYS_AHEAD} days.",
            "departure",
        )
    return departure


def make_plan(trip: Trip) -> Plan:
    route_set = _routes_for(trip)
    stops = [rest_stops(path.driving_seconds, trip.solo_driver) for path in route_set.paths]
    interval, checkpoints = _checkpoints_within_allowance(route_set.paths, stops, trip)

    longest = max(marks[-1].elapsed_seconds for marks in checkpoints)
    points = [mark.point for mark in chain.from_iterable(checkpoints)]
    end = min(trip.departure + longest + LATER_HOURS * HOUR, forecast_end() - 2 * HOUR)
    if trip.departure + longest > end:
        raise PlanError(
            "past_forecast", "This trip ends after the forecast does. Leave earlier.", "departure"
        )
    forecasts = get_forecasts(points, trip.departure, end)

    scored, scores = _score_routes(checkpoints, forecasts, trip, trip.departure)
    recommendation = recommend(scores)
    later = None
    if recommendation.winner is None:
        later = _next_open_departure(checkpoints, forecasts, trip)
    names = name_routes(route_set.paths)
    parts = zip(names, route_set.paths, stops, scored, scores, strict=True)
    routes = [PlannedRoute(*route) for route in parts]
    return Plan(trip, routes, recommendation, later, interval, route_set)


def make_heatmap(trip: Trip) -> Heatmap:
    """Severity at every corridor node for the 48 hours that follow departure."""
    corridor = build_corridor(_routes_for(trip).paths)
    points = [corridor.point(node) for node in corridor.nodes]
    times = _heatmap_times(trip.departure)
    forecasts = get_forecasts(points, times[0], times[-1])
    frames = []
    for point in points:
        hours = [forecasts[place_key(point)].at(time) for time in times]
        if None in hours:
            raise UpstreamError("weather_gap", "The heatmap forecast is incomplete. Try again.")
        frames.append([severity(weather, trip.load_lb) for weather in hours])
    return Heatmap(corridor, times, frames)


def hourly_positions(route: PlannedRoute, departure: float) -> list[Point]:
    """Where the truck is at each heatmap hour, so the map can show it under the weather."""
    return [
        route.path.at_second(driving_done(max(time - departure, 0), route.stops))
        for time in _heatmap_times(departure)
    ]


def _heatmap_times(departure: float) -> range:
    start = int(departure // HOUR) * HOUR
    return range(start, start + HEATMAP_HOURS * HOUR + 1, HOUR)


def _routes_for(trip: Trip) -> RouteSet:
    if miles_between(trip.origin.point, trip.destination.point) < MIN_TRIP_MILES:
        raise PlanError(
            "same_place", "Origin and destination are the same place. Change one.", "destination"
        )
    return find_routes(trip.origin.point, trip.destination.point, trip.load_lb)


def _checkpoints_within_allowance(
    paths: list[Path], stops: list[list[Stop]], trip: Trip
) -> tuple[int, list[list[Checkpoint]]]:
    """Use the interval the user asked for, or the next wider one if the trip is too long for it."""
    for interval in [i for i in INTERVALS if i >= trip.interval_miles]:
        checkpoints = [
            place_checkpoints(path, interval, rests)
            for path, rests in zip(paths, stops, strict=True)
        ]
        lookups = {place_key(mark.point) for mark in chain.from_iterable(checkpoints)}
        if len(lookups) <= MAX_WEATHER_LOOKUPS:
            break
    return interval, checkpoints


def _score_routes(
    checkpoints: list[list[Checkpoint]], forecasts: dict, trip: Trip, departure: float
) -> tuple[list[list[ScoredCheckpoint]], list[RouteScore]]:
    """Judge every checkpoint at the hour the truck reaches it, then add up each route."""
    scored, scores = [], []
    for route_id, marks in zip(ROUTE_IDS, checkpoints, strict=False):
        judged = []
        for mark in marks:
            eta = departure + mark.elapsed_seconds
            weather = forecasts[place_key(mark.point)].at(eta)
            if weather is None:
                raise UpstreamError(
                    "weather_gap",
                    "The weather service has no forecast for part of this trip. Try again.",
                )
            judged.append(ScoredCheckpoint(mark, eta, weather, assess(weather, trip.load_lb)))
        stretches = [(mark.risk.overall, mark.checkpoint.covers_miles) for mark in judged]
        scored.append(judged)
        scores.append(score(f"Route {route_id}", stretches, marks[-1].elapsed_seconds))
    return scored, scores


def _next_open_departure(
    checkpoints: list[list[Checkpoint]], forecasts: dict, trip: Trip
) -> LaterDeparture | None:
    """The first departure in the next 24 hours with a route clear of No Travel."""
    for hours in range(1, LATER_HOURS + 1):
        departure = trip.departure + hours * HOUR
        try:
            _, scores = _score_routes(checkpoints, forecasts, trip, departure)
        except UpstreamError:
            return None  # the forecast ends here
        if (winner := recommend(scores).winner) is not None:
            return LaterDeparture(departure, winner)
    return None
