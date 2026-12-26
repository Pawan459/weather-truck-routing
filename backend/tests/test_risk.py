"""Every edge in the risk table, and just either side of it."""

import random

import pytest

from planner.domain.risk import (
    RAIN,
    SNOW,
    WIND,
    Risk,
    Weather,
    assess,
    severity,
    wind_edges,
    wind_risk,
)

LOW, MODERATE, HIGH, SEVERE, NO_TRAVEL = Risk


@pytest.mark.parametrize(
    ("scale", "value", "expected"),
    [
        (WIND, 0, LOW),
        (WIND, 24.9, LOW),
        (WIND, 25, MODERATE),
        (WIND, 34, MODERATE),
        (WIND, 34.9, MODERATE),  # not rounded up to 35
        (WIND, 35, HIGH),
        (WIND, 44.9, HIGH),
        (WIND, 45, SEVERE),
        (WIND, 54.9, SEVERE),
        (WIND, 55, NO_TRAVEL),
        (WIND, 90, NO_TRAVEL),
        (RAIN, 0, LOW),
        (RAIN, 0.099, LOW),
        (RAIN, 0.10, MODERATE),
        (RAIN, 0.249, MODERATE),
        (RAIN, 0.25, HIGH),  # shared edge: the higher band
        (RAIN, 0.499, HIGH),
        (RAIN, 0.50, SEVERE),  # shared edge: the higher band
        (RAIN, 1.00, SEVERE),  # the table says No Travel is *over* 1.00
        (RAIN, 1.001, NO_TRAVEL),
        (SNOW, 0, LOW),
        (SNOW, 0.499, LOW),
        (SNOW, 0.5, MODERATE),
        (SNOW, 0.999, MODERATE),
        (SNOW, 1.0, HIGH),
        (SNOW, 1.999, HIGH),
        (SNOW, 2.0, SEVERE),
        (SNOW, 3.0, SEVERE),  # the table says No Travel is *over* 3.0
        (SNOW, 3.001, NO_TRAVEL),
    ],
)
def test_bands(scale, value, expected):
    assert scale.classify(value) == expected


@pytest.mark.parametrize(
    ("mph", "load_lb", "expected"),
    [
        # 55 mph and over: No Travel for any load
        (55, 0, NO_TRAVEL),
        (55, 80_000, NO_TRAVEL),
        # 45-54 mph: No Travel over 30,000 lb
        (45, 30_000, SEVERE),
        (45, 30_001, NO_TRAVEL),
        (54.9, 30_000, SEVERE),
        (54.9, 30_001, NO_TRAVEL),
        # 35-44 mph: Severe over 40,000 lb
        (35, 40_000, HIGH),
        (35, 40_001, SEVERE),
        (44.9, 40_000, HIGH),
        (44.9, 40_001, SEVERE),
        # Under 35 mph the load changes nothing
        (34.9, 80_000, MODERATE),
        (24.9, 80_000, LOW),
    ],
)
def test_load_rules(mph, load_lb, expected):
    assert wind_risk(mph, load_lb) == expected


def test_a_checkpoint_takes_its_worst_condition():
    result = assess(Weather(wind_mph=26, rain_in_hr=0.3, snow_in_hr=0.1), load_lb=0)
    assert (result.wind, result.rain, result.snow) == (MODERATE, HIGH, LOW)
    assert result.overall == HIGH
    assert not result.raised_by_load


def test_load_only_affects_wind():
    storm = Weather(wind_mph=10, rain_in_hr=0.6, snow_in_hr=0)
    assert assess(storm, 0).overall == assess(storm, 80_000).overall == SEVERE


def test_a_heavy_load_is_reported_as_the_reason():
    windy = Weather(wind_mph=40, rain_in_hr=0, snow_in_hr=0)
    assert not assess(windy, 40_000).raised_by_load
    assert assess(windy, 40_001).raised_by_load


def test_load_rules_never_lower_the_risk():
    for mph in range(0, 80):
        bands = [wind_risk(mph, load) for load in (0, 30_000, 30_001, 40_000, 40_001, 80_000)]
        assert bands == sorted(bands)


def test_heatmap_severity_always_matches_the_checkpoint_band():
    rng = random.Random(7)
    edges = [
        (w, r, s) for w in (25, 35, 45, 55) for r in (0.1, 0.25, 0.5, 1) for s in (0.5, 1, 2, 3)
    ]
    samples = [(rng.uniform(0, 90), rng.uniform(0, 2), rng.uniform(0, 5)) for _ in range(5000)]
    for wind, rain, snow in edges + samples:
        weather = Weather(wind, rain, snow)
        for load in (0, 35_000, 45_000):
            bands, level = assess(weather, load), severity(weather, load)
            # int(x * 50) // 50 is what the browser recovers from the JSON.
            for name in ("wind", "rain", "snow", "overall"):
                assert int(level[name] * 50) // 50 == getattr(bands, name)


@pytest.mark.parametrize(
    ("load_lb", "edges"),
    [(30_000, [25, 35, 45, 55]), (40_000, [25, 35, 45, 45]), (40_001, [25, 35, 35, 45])],
)
def test_the_legend_starts_each_wind_band_where_the_load_rules_do(load_lb, edges):
    assert wind_edges(load_lb) == edges
