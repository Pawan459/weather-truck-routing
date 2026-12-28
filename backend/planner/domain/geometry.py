"""Distances and positions on the globe, in miles."""

from bisect import bisect_right
from collections.abc import Iterator
from dataclasses import dataclass, field
from math import asin, atan2, cos, degrees, hypot, pi, radians, sin, sqrt

EARTH_RADIUS_MI = 3958.8
MILES_PER_DEGREE = pi * EARTH_RADIUS_MI / 180

Point = tuple[float, float]  # (latitude, longitude)


def miles_between(a: Point, b: Point) -> float:
    lat1, lon1, lat2, lon2 = map(radians, (*a, *b))
    h = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_MI * asin(sqrt(h))


def bearing(a: Point, b: Point) -> float:
    lat1, lon1, lat2, lon2 = map(radians, (*a, *b))
    x = sin(lon2 - lon1) * cos(lat2)
    y = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(lon2 - lon1)
    return degrees(atan2(x, y)) % 360


def offset(point: Point, bearing_deg: float, miles: float) -> Point:
    """The point `miles` away on a compass bearing (flat-earth, fine for a few hundred miles)."""
    lat, lon = point
    new_lat = lat + miles * cos(radians(bearing_deg)) / MILES_PER_DEGREE
    mid_lat = radians((lat + new_lat) / 2)
    return new_lat, lon + miles * sin(radians(bearing_deg)) / (MILES_PER_DEGREE * cos(mid_lat))


@dataclass(frozen=True, eq=False)
class Path:
    """A drivable line with the miles and driving seconds reached at every point.

    Compared by identity (`eq=False`): comparing thousands of points is slow and never needed.
    """

    points: list[Point]
    miles: list[float]
    seconds: list[float]
    roads: list[tuple[float, str]] = field(default_factory=list)  # (starts at mile, road name)

    @property
    def total_miles(self) -> float:
        return self.miles[-1]

    @property
    def driving_seconds(self) -> float:
        return self.seconds[-1]

    def at_mile(self, mile: float) -> tuple[Point, float]:
        """Position and driving seconds at a mile mark."""
        return self._interpolate(self.miles, mile, self.seconds)

    def at_second(self, second: float) -> Point:
        return self._interpolate(self.seconds, second, self.miles)[0]

    def road_at(self, mile: float) -> str:
        index = bisect_right([start for start, _ in self.roads], mile) - 1
        return self.roads[max(index, 0)][1] if self.roads else ""

    def _interpolate(
        self, axis: list[float], value: float, other: list[float]
    ) -> tuple[Point, float]:
        i = min(max(bisect_right(axis, value) - 1, 0), len(axis) - 2)
        span = axis[i + 1] - axis[i]
        t = min(max((value - axis[i]) / span, 0.0), 1.0) if span else 0.0
        (lat1, lon1), (lat2, lon2) = self.points[i], self.points[i + 1]
        point = (lat1 + (lat2 - lat1) * t, lon1 + (lon2 - lon1) * t)
        return point, other[i] + (other[i + 1] - other[i]) * t

    def every(self, step_miles: float) -> Iterator[Point]:
        """Evenly spaced points, both ends included."""
        count = max(int(self.total_miles / step_miles), 1)
        return (self.at_mile(self.total_miles * i / count)[0] for i in range(count + 1))


def simplify(points: list[Point], tolerance_miles: float) -> list[Point]:
    """Douglas-Peucker line simplification, so the browser gets a light but faithful line."""
    if len(points) < 3:
        return points
    scale_x = MILES_PER_DEGREE * cos(radians(points[0][0]))
    flat = [(lon * scale_x, lat * MILES_PER_DEGREE) for lat, lon in points]
    keep = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (x1, y1), (x2, y2) = flat[first], flat[last]
        dx, dy = x2 - x1, y2 - y1
        length = hypot(dx, dy)
        farthest, distance = first, tolerance_miles
        for i in range(first + 1, last):
            x, y = flat[i]
            d = abs(dy * (x - x1) - dx * (y - y1)) / length if length else hypot(x - x1, y - y1)
            if d > distance:
                farthest, distance = i, d
        if farthest != first:
            keep.add(farthest)
            stack += [(first, farthest), (farthest, last)]
    return [points[i] for i in sorted(keep)]
