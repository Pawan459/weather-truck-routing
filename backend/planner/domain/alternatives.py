"""Rules for what counts as a genuinely different route, and where to look for one."""

from functools import lru_cache

from planner.domain.geometry import Path, Point, bearing, miles_between, offset

SAMPLE_MILES = 0.5
CELL_DEGREES = 0.01  # about 0.7 mile; two carriageways of one highway fall in the same cells
ROW = 100_000  # a cell is one number, row * ROW + column, which keeps the sets small


def _cell(point: Point) -> int:
    return round(point[0] / CELL_DEGREES) * ROW + round(point[1] / CELL_DEGREES)


# One search compares the same few routes many times, so each is laid out once.
@lru_cache(maxsize=16)
def _cells(path: Path) -> list[int]:
    return [_cell(point) for point in path.every(SAMPLE_MILES)]


@lru_cache(maxsize=16)
def _cells_around(path: Path) -> set[int]:
    around = [row + column for row in (-ROW, 0, ROW) for column in (-1, 0, 1)]
    return {cell + step for cell in set(_cells(path)) for step in around}


def forget_layouts() -> None:
    """Free the laid-out routes once a search ends. A long one takes several megabytes."""
    _cells.cache_clear()
    _cells_around.cache_clear()


def shared_fraction(candidate: Path, other: Path) -> float:
    """Share of the candidate's miles that run along the other route."""
    cells, near_other = _cells(candidate), _cells_around(other)
    return sum(cell in near_other for cell in cells) / len(cells)


def doubles_back(path: Path, limit: float = 0.04) -> bool:
    """True when the route drives out to a point and returns on the same road."""
    last_visit: dict[int, int] = {}
    repeated = 0
    cells = _cells(path)
    for i, cell in enumerate(cells):
        if cell in last_visit and i - last_visit[cell] > 4:
            repeated += 1
        last_visit[cell] = i
    return repeated / len(cells) > limit


def is_distinct(candidate: Path, chosen: list[Path], max_shared: float) -> bool:
    return all(shared_fraction(candidate, route) <= max_shared for route in chosen)


def passes_near(path: Path, point: Point) -> bool:
    """True when the route comes within about a mile of the point."""
    return _cell(point) in _cells_around(path)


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
