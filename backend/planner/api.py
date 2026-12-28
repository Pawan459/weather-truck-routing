"""HTTP layer: validate the request, run the plan, shape the JSON. No rules live here."""

from dataclasses import asdict
from datetime import datetime
from threading import BoundedSemaphore, Lock
from weakref import WeakValueDictionary
from zoneinfo import ZoneInfo

from django.http import QueryDict
from rest_framework import serializers
from rest_framework.exceptions import Throttled
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView, exception_handler

from config.ready import keep_for
from planner.domain.geometry import Point
from planner.domain.risk import RAIN, SNOW, WIND, Risk, wind_edges
from planner.domain.schedule import Stop, elapsed
from planner.errors import PlanError
from planner.plan import (
    INTERVALS,
    ROUTE_IDS,
    Heatmap,
    Plan,
    PlannedRoute,
    ScoredCheckpoint,
    Trip,
    hourly_positions,
    make_heatmap,
    make_plan,
    parse_departure,
)
from planner.services import places
from planner.services.places import Place, timezone_at
from planner.services.routing import first_look

# Trips wait on slow services. At most 8 of the server's 16 threads do that at once, so the page,
# the place search and the health check have threads left.
_open_slots = BoundedSemaphore(8)
_same_trip: WeakValueDictionary[str, Lock] = WeakValueDictionary()

NOW_SECONDS, LATER_SECONDS = 5 * 60, 10 * 60  # how long a finished answer is given again
PLACES_SECONDS = 24 * 3600


class PlaceField(serializers.Serializer):
    label = serializers.CharField(max_length=200)
    lat = serializers.FloatField(min_value=-90, max_value=90, required=False)
    lon = serializers.FloatField(min_value=-180, max_value=180, required=False)

    def validate(self, data):
        if ("lat" in data) != ("lon" in data):
            raise serializers.ValidationError("Send both lat and lon, or neither.")
        return data


class TripSerializer(serializers.Serializer):
    origin = PlaceField()
    destination = PlaceField()
    departure = serializers.CharField(allow_null=True, default=None)
    load_lb = serializers.FloatField(
        min_value=0,
        max_value=80_000,
        error_messages={"max_value": "Loads over 80,000 lb need a permit and a planned route."},
    )
    interval_miles = serializers.ChoiceField(choices=INTERVALS, default=25)
    solo_driver = serializers.BooleanField(default=True)

    def validate_departure(self, text):
        if text is not None:
            try:
                datetime.fromisoformat(text)
            except ValueError:
                raise serializers.ValidationError(
                    "Use a date and time like 2026-01-31T08:00."
                ) from None
        return text


def _resolve(data: dict, field: str) -> Place:
    if "lat" in data:
        return Place(data["label"], data["lat"], data["lon"])
    return places.find(data["label"], field)


class PlacesView(APIView):
    def get(self, request: Request) -> Response:
        text = request.query_params.get("q", "").strip()[:200]
        matches = places.suggest(text) if len(text) >= 2 else []
        headers = {"Cache-Control": keep_for(PLACES_SECONDS)} if matches else None
        return Response({"places": [_place_json(place) for place in matches]}, headers=headers)


class TripView(APIView):
    throttle_scope = "trip"

    def get(self, request: Request) -> Response:
        if not _open_slots.acquire(blocking=False):
            raise Throttled(10, "Many trips are being planned right now.")
        try:
            # The same trip asked twice at once is worked out once; the second finds it cached.
            with _same_trip.setdefault(request.get_full_path(), Lock()):
                fields = _trip_fields(request.query_params)
                answer = self.answer(_read_trip(fields))
        finally:
            _open_slots.release()
        # "Now" moves on, so that answer holds for half as long.
        seconds = NOW_SECONDS if fields["departure"] is None else LATER_SECONDS
        return Response(answer, headers={"Cache-Control": keep_for(seconds)})


class PlanView(TripView):
    def answer(self, trip: Trip) -> dict:
        return plan_json(make_plan(trip))


class HeatmapView(TripView):
    def answer(self, trip: Trip) -> dict:
        return heatmap_json(make_heatmap(trip), trip.origin.timezone)


class RoadView(TripView):
    """A first line for the map, while the truck's routes and their weather are worked out."""

    def answer(self, trip: Trip) -> dict:
        miles, line = first_look(trip.origin.point, trip.destination.point)
        return {"miles": round(miles), "line": [_lon_lat(point) for point in line]}


class HealthView(APIView):
    throttle_classes = ()  # Docker and the host ask often

    def get(self, request: Request) -> Response:
        return Response({"status": "ok"})


def _trip_fields(query: QueryDict) -> dict:
    """The trip in an address. The page's own links use the same names."""

    def place(name: str) -> dict:
        fields = {"label": query.get(name, "")}
        if position := query.get(f"{name}_at"):
            fields["lat"], _, fields["lon"] = position.partition(",")
        return fields

    leave = query.get("leave", "now")
    fields = {
        "origin": place("from"),
        "destination": place("to"),
        "departure": None if leave == "now" else leave,
        "solo_driver": query.get("driver") != "team",
    }
    names = {"load": "load_lb", "every": "interval_miles"}
    return fields | {field: query[name] for name, field in names.items() if name in query}


def _read_trip(fields: dict) -> Trip:
    form = TripSerializer(data=fields)
    form.is_valid(raise_exception=True)
    trip = form.validated_data
    trip["origin"] = _resolve(trip["origin"], "origin")
    trip["destination"] = _resolve(trip["destination"], "destination")
    trip["departure"] = parse_departure(trip["departure"], trip["origin"])
    return Trip(**trip)


def on_error(error: Exception, context: dict) -> Response | None:
    """Give every failure the same shape: {code, message, field}."""
    if isinstance(error, PlanError):
        body = _error_json(error.code, error.message, error.field, error.retry_after)
        return Response(body, status=error.status)
    response = exception_handler(error, context)
    if isinstance(error, serializers.ValidationError):
        field, message = _first_problem(error.detail)
        response.data = _error_json("invalid", message, field)
    elif response is not None:
        response.data = _error_json("error", str(error), retry_after=getattr(error, "wait", None))
    return response


def _error_json(
    code: str, message: str, field: str | None = None, retry_after: int | None = None
) -> dict:
    return {"code": code, "message": message, "field": field, "retry_after": retry_after}


def _first_problem(detail) -> tuple[str | None, str]:
    field = None
    while not isinstance(detail, str):
        if isinstance(detail, dict):
            key, detail = next(iter(detail.items()))
            field = field or (None if key == "non_field_errors" else key)
        else:
            detail = detail[0]
    return field, str(detail)


def plan_json(plan: Plan) -> dict:
    trip = plan.trip
    best_first = plan.recommendation.ranking
    return {
        "trip": {
            "origin": _place_json(trip.origin),
            "destination": _place_json(trip.destination),
            "departure": _local_time(trip.departure, trip.origin.timezone),
            "load_lb": trip.load_lb,
            "interval_miles": plan.interval_miles,
            "solo_driver": trip.solo_driver,
        },
        "rules": {
            "wind": {"unit": WIND.unit, "edges": wind_edges(trip.load_lb)},
            "rain": {"unit": RAIN.unit, "edges": RAIN.edges},
            "snow": {"unit": SNOW.unit, "edges": SNOW.edges},
        },
        "routes": [
            _route_json(route, line, i, best_first.index(i) + 1, trip)
            for i, (route, line) in enumerate(zip(plan.routes, plan.route_set.lines, strict=True))
        ],
        "recommendation": {
            "route_id": _route_id(plan.recommendation.winner),
            "reason": plan.recommendation.reason,
            "later": plan.later
            and {
                "departure": _local_time(plan.later.departure, trip.origin.timezone),
                "route_id": _route_id(plan.later.route_index),
            },
        },
        "notices": _notices(plan),
    }


def _notices(plan: Plan) -> list[str]:
    notices = []
    if plan.interval_miles != plan.trip.interval_miles:
        notices.append(
            f"Weather is sampled every {plan.interval_miles} miles. Every "
            f"{plan.trip.interval_miles} miles on a trip this long is more lookups than the "
            "free weather service allows."
        )
    if not plan.route_set.truck_profile:
        cause = "cannot cover this trip" if plan.route_set.settled else "did not answer"
        notices.append(
            f"These routes come from general road routing, because truck routing {cause}. "
            "Check bridge heights and weight limits."
        )
    count = len(plan.routes)
    if not plan.route_set.settled:
        notices.append(
            "A routing service did not answer, so a better choice of routes may be missing. "
            "Plan this trip again in five minutes."
        )
    elif count < 3:
        found = (
            "Only one road route exists" if count == 1 else f"Only {count} different routes exist"
        )
        notices.append(f"{found} for this trip within a reasonable drive time.")
    elif plan.route_set.detours:
        notices.append(
            f"The routing service offered {count - plan.route_set.detours} of these routes. "
            "We added the rest, so you have three to compare."
        )
    return notices


def _route_json(route: PlannedRoute, line: list[Point], index: int, rank: int, trip: Trip) -> dict:
    marks = route.checkpoints
    miles = dict.fromkeys(Risk, 0.0)
    for mark in marks:
        miles[mark.risk.overall] += mark.checkpoint.covers_miles
    return {
        "id": _route_id(index),
        "rank": rank,
        "name": route.name,
        "miles": round(route.path.total_miles, 1),
        "driving_minutes": round(route.path.driving_seconds / 60),
        "travel_minutes": route.score.travel_minutes,
        "arrival": _local_time(marks[-1].eta, timezone_at(marks[-1].checkpoint.point)),
        "worst_risk": max(mark.risk.overall for mark in marks),
        "average_risk": route.score.average_risk,
        "miles_by_risk": [round(miles[risk], 1) for risk in Risk],
        "line": [_lon_lat(point) for point in line],
        "checkpoints": [_checkpoint_json(mark) for mark in marks],
        "stops": [_stop_json(stop, route, trip) for stop in route.stops],
        "truck_by_hour": [_lon_lat(p) for p in hourly_positions(route, trip.departure)],
    }


def _stop_json(stop: Stop, route: PlannedRoute, trip: Trip) -> dict:
    begins = trip.departure + elapsed(stop.driving_seconds, route.stops)
    timezone = timezone_at(route.path.at_second(stop.driving_seconds))
    return {"minutes": stop.duration // 60, "begins": _local_time(begins, timezone)}


def _checkpoint_json(mark: ScoredCheckpoint) -> dict:
    checkpoint, weather, risk = mark.checkpoint, mark.weather, mark.risk
    return {
        "mile": round(checkpoint.mile, 1),
        "covers_miles": round(checkpoint.covers_miles, 1),
        "position": _lon_lat(checkpoint.point),
        "road": checkpoint.road,
        "eta": _local_time(mark.eta, timezone_at(checkpoint.point)),
        "risk": risk.overall,
        "raised_by_load": risk.raised_by_load,
        "wind": {"value": weather.wind_mph, "risk": risk.wind},
        "rain": {"value": round(weather.rain_in_hr, 3), "risk": risk.rain},
        "snow": {"value": round(weather.snow_in_hr, 3), "risk": risk.snow},
        "gust_mph": weather.gust_mph,
    }


def heatmap_json(heatmap: Heatmap, timezone: str) -> dict:
    """Severities travel as whole numbers, 50 per risk band, rounded down to stay in band."""
    return {
        "times": [_local_time(time, timezone) for time in heatmap.times],
        **asdict(heatmap.corridor),
        "layers": {
            layer: [[int(hour[layer] * 50) for hour in node] for node in heatmap.frames]
            for layer in ("overall", "wind", "rain", "snow")
        },
    }


def _route_id(index: int | None) -> str | None:
    return None if index is None else ROUTE_IDS[index]


def _place_json(place: Place) -> dict:
    return {"label": place.label, "lat": place.lat, "lon": place.lon}


def _local_time(moment: float, timezone: str) -> dict:
    """Wall-clock time where the truck is, with the zone's short name.

    The server does this for the browser on purpose. Alberta and British Columbia stopped
    changing their clocks in 2026, and many browsers still carry the old rules.
    """
    local = datetime.fromtimestamp(moment, ZoneInfo(timezone))
    return {"at": int(moment), "local": f"{local:%Y-%m-%dT%H:%M}", "zone": local.tzname()}


def _lon_lat(point: tuple[float, float]) -> list[float]:
    return [round(point[1], 5), round(point[0], 5)]
