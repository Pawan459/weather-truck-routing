"""Rules for what counts as a genuinely different route, and where to look for one."""

from planner.domain.geometry import Path, Point, bearing, miles_between, offset

SAMPLE_MILES = 0.5
CELL_DEGREES = 0.01  # about 0.7 mile; two carriageways of one highway fall in the same cells


def _cell(point: Point) -> tuple[int, int]:
    return round(point[0] / CELL_DEGREES), round(point[1] / CELL_DEGREES)


def shared_fraction(candidate: Path, other: Path) -> float:
    """Share of the candidate's miles that run along the other route."""
    near_other = {
        (row + dr, col + dc)
        for row, col in map(_cell, other.every(SAMPLE_MILES))
        for dr in (-1, 0, 1)
        for dc in (-1, 0, 1)
    }
    samples = candidate.every(SAMPLE_MILES)
    return sum(_cell(point) in near_other for point in samples) / len(samples)


def doubles_back(path: Path, limit: float = 0.04) -> bool:
    """True when the route drives out to a point and returns on the same road."""
    last_visit: dict[tuple[int, int], int] = {}
    repeated = 0
    samples = path.every(SAMPLE_MILES)
    for i, cell in enumerate(map(_cell, samples)):
        if cell in last_visit and i - last_visit[cell] > 4:
            repeated += 1
        last_visit[cell] = i
    return repeated / len(samples) > limit


def is_distinct(candidate: Path, chosen: list[Path], max_shared: float) -> bool:
    return all(shared_fraction(candidate, route) <= max_shared for route in chosen)


def passes_near(path: Path, point: Point, miles: float = 1.0) -> bool:
    return any(miles_between(point, other) <= miles for other in path.every(SAMPLE_MILES))


def via_points(fastest: Path) -> list[Point]:
    """Places to steer an extra route through, most promising first.

    They sit either side of the fastest route: at its middle, then a third and two thirds of
    the way along. The distance grows with the trip: 10, 20 and 30 miles aside on a 100 mile
    trip.
    """
    origin, destination = fastest.points[0], fastest.points[-1]
    across = bearing(origin, destination) + 90
    straight = miles_between(origin, destination)
    points = []
    for along in (1 / 2, 1 / 3, 2 / 3):
        start, _ = fastest.at_mile(fastest.total_miles * along)
        for aside in (0.1, 0.2, 0.3):
            points += [offset(start, across, side * aside * straight) for side in (1, -1)]
    return points
