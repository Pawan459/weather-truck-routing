"""HTTP layer: validate the request, run the plan, shape the JSON. No rules live here."""

from datetime import datetime
from zoneinfo import ZoneInfo

from rest_framework import serializers
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView, exception_handler

from planner.domain.geometry import simplify
from planner.domain.risk import RAIN, SNOW, WIND, Risk, Scale
from planner.errors import PlanError
from planner.plan import (
    HEATMAP_HOURS,
    HOUR,
    INTERVALS,
    ROUTE_IDS,
    Heatmap,
    Plan,
    PlannedRoute,
    Trip,
    hourly_positions,
    make_heatmap,
    make_plan,
    parse_departure,
    stop_details,
)
from planner.services import places
from planner.services.places import Place, timezone_at

LINE_TOLERANCE_MILES = 0.03  # 50 metres, invisible at the zooms a trip is viewed at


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

    def to_trip(self) -> Trip:
        data = self.validated_data
        origin = _resolve(data["origin"], "origin")
        return Trip(
            origin=origin,
            destination=_resolve(data["destination"], "destination"),
            departure=parse_departure(data["departure"], origin),
            load_lb=data["load_lb"],
            interval_miles=data["interval_miles"],
            solo_driver=data["solo_driver"],
        )


def _resolve(data: dict, field: str) -> Place:
    if "lat" in data:
        return Place(data["label"], data["lat"], data["lon"])
    return places.find(data["label"], field)


class PlacesView(APIView):
    def get(self, request: Request) -> Response:
        text = request.query_params.get("q", "").strip()[:200]
        matches = places.search(text) if len(text) >= 2 else []
        return Response({"places": [_place_json(place) for place in matches]})


class PlanView(APIView):
    def post(self, request: Request) -> Response:
        return Response(plan_json(make_plan(_read_trip(request))))


class HeatmapView(APIView):
    def post(self, request: Request) -> Response:
        trip = _read_trip(request)
        return Response(heatmap_json(make_heatmap(trip), trip.origin.timezone))


class HealthView(APIView):
    def get(self, request: Request) -> Response:
        return Response({"status": "ok"})


def _read_trip(request: Request) -> Trip:
    serializer = TripSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    return serializer.to_trip()


def on_error(error: Exception, context: dict) -> Response | None:
    """Give every failure the same shape: {code, message, field}."""
    if isinstance(error, PlanError):
        body = {
            "code": error.code,
            "message": error.message,
            "field": error.field,
            "retry_after": error.retry_after,
        }
        return Response(body, status=error.status)
    if isinstance(error, serializers.ValidationError):
        field, message = _first_problem(error.detail)
        return Response(
            {"code": "invalid", "message": message, "field": field, "retry_after": None}, status=400
        )
    response = exception_handler(error, context)
    if response is not None:
        response.data = {"code": "error", "message": str(error), "field": None, "retry_after": None}
    return response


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
        "rules": {"wind": _scale_json(WIND), "rain": _scale_json(RAIN), "snow": _scale_json(SNOW)},
        "routes": [
            _route_json(route, i, best_first.index(i) + 1, trip)
            for i, route in enumerate(plan.routes)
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
        notices.append(
            "These routes come from general road routing, because truck routing could not "
            "cover this trip. Check bridge heights and weight limits."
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
        extra = plan.route_set.detours
        notices.append(
            f"The routing service offered {count - extra} of these routes. We found "
            f"{'the other' if extra == 1 else 'the others'} by steering through a road to one side."
        )
    return notices


def _route_json(route: PlannedRoute, index: int, rank: int, trip: Trip) -> dict:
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
        "line": [_lon_lat(p) for p in simplify(route.path.points, LINE_TOLERANCE_MILES)],
        "checkpoints": [_checkpoint_json(mark) for mark in marks],
        "stops": [
            {
                "minutes": stop.duration // 60,
                "begins": _local_time(begins, timezone_at(point)),
            }
            for stop, point, begins in stop_details(route, trip.departure)
        ],
        "truck_by_hour": [_lon_lat(p) for p in hourly_positions(route, trip.departure)],
    }


def _checkpoint_json(mark) -> dict:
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
    grid = heatmap.corridor

    def layer(name: str) -> list[list[int]]:
        return [[int(getattr(hour, name) * 50) for hour in node] for node in heatmap.frames]

    return {
        "times": [
            _local_time(heatmap.start + hour * HOUR, timezone) for hour in range(HEATMAP_HOURS + 1)
        ],
        "south": grid.south,
        "west": grid.west,
        "lat_step": grid.lat_step,
        "lon_step": grid.lon_step,
        "rows": grid.rows,
        "cols": grid.cols,
        "half_width_miles": grid.half_width_miles,
        "nodes": grid.nodes,
        "layers": {name: layer(name) for name in ("overall", "wind", "rain", "snow")},
    }


def _route_id(index: int | None) -> str | None:
    return None if index is None else ROUTE_IDS[index]


def _place_json(place: Place) -> dict:
    return {"label": place.label, "lat": place.lat, "lon": place.lon}


def _scale_json(scale: Scale) -> dict:
    return {"unit": scale.unit, "edges": scale.edges}


def _local_time(moment: float, timezone: str) -> dict:
    """Wall-clock time where the truck is, with the zone's short name.

    The server does this for the browser on purpose. Alberta and British Columbia stopped
    changing their clocks in 2026, and many browsers still carry the old rules.
    """
    local = datetime.fromtimestamp(moment, ZoneInfo(timezone))
    return {"at": int(moment), "local": f"{local:%Y-%m-%dT%H:%M}", "zone": local.tzname()}


def _lon_lat(point: tuple[float, float]) -> list[float]:
    return [round(point[1], 5), round(point[0], 5)]
