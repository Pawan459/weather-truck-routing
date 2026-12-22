"""When the truck is where: checkpoints, driver rest and arrival times."""

from dataclasses import dataclass

from planner.domain.geometry import Path, Point

HOUR = 3600
SHIFT_DRIVING = 11 * HOUR  # US hours-of-service: at most 11 hours of driving...
DAILY_REST = 10 * HOUR  # ...then 10 hours off duty
BREAK_AFTER = 8 * HOUR  # and a 30 minute break after 8 hours of driving
BREAK = HOUR // 2


@dataclass(frozen=True)
class Stop:
    driving_seconds: float  # driving done when the stop begins
    duration: int


@dataclass(frozen=True)
class Checkpoint:
    mile: float
    point: Point
    road: str
    elapsed_seconds: float  # since departure, rest included
    covers_miles: float  # the stretch of road this checkpoint stands for


def rest_stops(driving_seconds: float, solo_driver: bool) -> list[Stop]:
    """Stops a lone driver must make. A team swaps seats, so it has none."""
    if not solo_driver:
        return []
    stops = []
    shift_start = 0.0
    while shift_start < driving_seconds:
        stops.append(Stop(shift_start + BREAK_AFTER, BREAK))
        stops.append(Stop(shift_start + SHIFT_DRIVING, DAILY_REST))
        shift_start += SHIFT_DRIVING
    return [stop for stop in stops if stop.driving_seconds < driving_seconds]


def elapsed(driving_seconds: float, stops: list[Stop]) -> float:
    """Clock time since departure once this much driving is done."""
    return driving_seconds + sum(s.duration for s in stops if s.driving_seconds < driving_seconds)


def driving_done(elapsed_seconds: float, stops: list[Stop]) -> float:
    """The inverse of `elapsed`: driving finished at a moment on the clock."""
    rested = 0.0
    for stop in stops:
        begins = stop.driving_seconds + rested
        if elapsed_seconds <= begins:
            break
        if elapsed_seconds < begins + stop.duration:
            return stop.driving_seconds
        rested += stop.duration
    return elapsed_seconds - rested


def place_checkpoints(path: Path, interval_miles: float, stops: list[Stop]) -> list[Checkpoint]:
    """A checkpoint at the origin, every `interval_miles` after it, and at the destination.

    Each one covers the road halfway to its neighbours, so the covered miles always add up
    to the length of the route.
    """
    total = path.total_miles
    marks = []
    mile = 0.0
    while mile < total:
        marks.append(mile)
        mile += interval_miles
    marks.append(total)

    checkpoints = []
    for i, mile in enumerate(marks):
        starts = (marks[i - 1] + mile) / 2 if i > 0 else 0.0
        ends = (mile + marks[i + 1]) / 2 if i < len(marks) - 1 else total
        point, driving_seconds = path.at_mile(mile)
        checkpoints.append(
            Checkpoint(
                mile=mile,
                point=point,
                road=path.road_at(mile),
                elapsed_seconds=elapsed(driving_seconds, stops),
                covers_miles=ends - starts,
            )
        )
    return checkpoints
