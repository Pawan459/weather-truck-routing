from itertools import pairwise

import pytest

from planner.domain.geometry import Path
from planner.domain.schedule import (
    HOUR,
    driving_done,
    elapsed,
    place_checkpoints,
    rest_stops,
)


def straight(miles, hours):
    return Path([(40.0, -100.0), (40.0, -90.0)], [0.0, miles], [0.0, hours * HOUR])


@pytest.mark.parametrize("interval", [10, 25, 50])
def test_checkpoints_sit_on_the_interval_and_cover_the_whole_route(interval):
    marks = place_checkpoints(straight(130, 2), interval, [])
    assert [m.mile for m in marks[:-1]] == [i * interval for i in range(len(marks) - 1)]
    assert marks[-1].mile == 130
    assert sum(m.covers_miles for m in marks) == pytest.approx(130)


def test_each_checkpoint_covers_the_road_halfway_to_its_neighbours():
    marks = place_checkpoints(straight(60, 1), 25, [])
    assert [m.mile for m in marks] == [0, 25, 50, 60]
    assert [m.covers_miles for m in marks] == [12.5, 25, 17.5, 5]


def test_a_route_that_ends_on_the_interval_has_no_duplicate_checkpoint():
    assert [m.mile for m in place_checkpoints(straight(50, 1), 25, [])] == [0, 25, 50]


def test_arrival_uses_local_speed_not_the_trip_average():
    # 10 miles of city in an hour, then 60 miles of highway in an hour.
    path = Path([(40, -100), (40, -99.8), (40, -98.7)], [0, 10, 70], [0, HOUR, 2 * HOUR])
    marks = place_checkpoints(path, 10, [])
    assert marks[1].elapsed_seconds == HOUR
    assert marks[4].elapsed_seconds == pytest.approx(1.5 * HOUR)


@pytest.mark.parametrize(
    ("driving_hours", "clock_hours"),
    [
        (8, 8),  # the break starts after 8 hours, so this arrival is still on time
        (8.1, 8.6),
        (11, 11.5),
        (11.1, 21.6),
        (19.1, 30.1),  # second shift, second break
        (22.1, 43.1),
    ],
)
def test_solo_driver_rest(driving_hours, clock_hours):
    stops = rest_stops(driving_hours * HOUR, solo_driver=True)
    assert elapsed(driving_hours * HOUR, stops) == pytest.approx(clock_hours * HOUR)


def test_a_team_never_stops():
    assert rest_stops(60 * HOUR, solo_driver=False) == []


def test_driving_done_reverses_elapsed_and_stands_still_during_rest():
    stops = rest_stops(30 * HOUR, solo_driver=True)
    for hours in (0, 3, 8, 10.9, 12, 25, 29.9):
        assert driving_done(elapsed(hours * HOUR, stops), stops) == pytest.approx(hours * HOUR)
    assert driving_done(15 * HOUR, stops) == 11 * HOUR
    path = [driving_done(h * HOUR, stops) for h in range(60)]
    assert all(a <= b for a, b in pairwise(path))
