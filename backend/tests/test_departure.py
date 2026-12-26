from datetime import UTC, datetime

import pytest

from planner.errors import PlanError
from planner.plan import parse_departure
from planner.services.places import Place

DENVER = Place("Denver", 39.74, -104.99)
CALGARY = Place("Calgary", 51.05, -114.06)


def utc(*parts):
    return datetime(*parts, tzinfo=UTC).timestamp()


def test_departure_is_read_in_the_origin_time_zone():
    now = utc(2026, 12, 22, 12)
    assert parse_departure("2026-12-23T08:00", DENVER, now) == utc(2026, 12, 23, 15)


def test_no_departure_means_now():
    assert parse_departure(None, DENVER, 1234.0) == 1234.0


def test_alberta_no_longer_changes_its_clocks():
    # Permanent UTC-6 since 2026. Old time zone data would say 15:00.
    now = utc(2026, 12, 22, 12)
    assert parse_departure("2026-12-23T08:00", CALGARY, now) == utc(2026, 12, 23, 14)


def test_a_time_skipped_in_spring_moves_an_hour_later():
    # 14 March 2027: 02:00 jumps to 03:00 in Denver, so 02:30 becomes 03:30 MDT.
    now = utc(2027, 3, 13, 12)
    assert parse_departure("2027-03-14T02:30", DENVER, now) == utc(2027, 3, 14, 9, 30)


def test_a_time_repeated_in_autumn_means_the_first_one():
    # 7 November 2027: 01:30 happens in MDT and again in MST.
    now = utc(2027, 11, 6, 12)
    assert parse_departure("2027-11-07T01:30", DENVER, now) == utc(2027, 11, 7, 7, 30)


def test_an_exact_moment_is_kept():
    # The page sends this for the heatmap. 08:30 UTC is the second 01:30 that morning.
    now = utc(2027, 11, 6, 12)
    assert parse_departure("2027-11-07T08:30:00.000Z", DENVER, now) == utc(2027, 11, 7, 8, 30)


@pytest.mark.parametrize(
    ("text", "code"),
    [("2026-12-22T04:40", "departure_past"), ("2027-01-02T06:00", "departure_too_far")],
)
def test_departures_outside_the_forecast_are_refused(text, code):
    now = utc(2026, 12, 22, 12)  # 05:00 in Denver
    with pytest.raises(PlanError) as error:
        parse_departure(text, DENVER, now)
    assert error.value.code == code
    assert error.value.field == "departure"


def test_a_later_departure_we_suggest_ourselves_is_accepted():
    # Ten days ahead is the limit for a new trip; a suggestion can be up to a day later.
    now = utc(2026, 12, 22, 12)
    assert parse_departure("2027-01-02T04:00", DENVER, now) == utc(2027, 1, 2, 11)


def test_a_departure_a_few_minutes_ago_is_fine():
    now = utc(2026, 12, 22, 12)
    assert parse_departure("2026-12-22T04:55", DENVER, now) == now - 300
