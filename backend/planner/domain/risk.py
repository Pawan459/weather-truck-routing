"""Weather risk rules, as pure functions.

Edges the risk table leaves open, and what we chose:

* Wind bands are printed as whole numbers (25-34, 35-44). We do not round, so
  34.9 mph is Moderate and 35.0 mph is High.
* Rain and snow bands share their edges (0.10-0.25, 0.25-0.50). A value on a shared
  edge takes the higher band: 0.25 in/hr is High.
* The table prints ">1.00" and ">3.0" for No Travel, so exactly 1.00 in/hr of rain and
  exactly 3.0 in/hr of snow stay Severe. Wind prints ">=55", so 55.0 mph is No Travel.
* Load rules print ">30,000 lb" and ">40,000 lb", so exactly 40,000 lb is not over.
"""

from dataclasses import dataclass
from enum import IntEnum

HEAVY_LOAD_LB = 30_000
VERY_HEAVY_LOAD_LB = 40_000


class Risk(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return self.name.replace("_", " ").title()


@dataclass(frozen=True)
class Scale:
    """The lower edge of each band above Low for one kind of weather."""

    unit: str
    moderate: float
    high: float
    severe: float
    no_travel: float
    no_travel_includes_edge: bool

    @property
    def edges(self) -> tuple[float, float, float, float]:
        return (self.moderate, self.high, self.severe, self.no_travel)

    def classify(self, value: float) -> Risk:
        if value > self.no_travel or (self.no_travel_includes_edge and value == self.no_travel):
            return Risk.NO_TRAVEL
        if value >= self.severe:
            return Risk.SEVERE
        if value >= self.high:
            return Risk.HIGH
        if value >= self.moderate:
            return Risk.MODERATE
        return Risk.LOW

    def position_in_band(self, value: float) -> float:
        """How far a value sits through its own band, from 0 up to (not including) 1."""
        band = self.classify(value)
        lower = (0.0, *self.edges)[band]
        upper = (*self.edges, self.no_travel * 1.5)[band]
        return min((value - lower) / (upper - lower), 0.999)


WIND = Scale("mph", 25, 35, 45, 55, no_travel_includes_edge=True)
RAIN = Scale("in/hr", 0.10, 0.25, 0.50, 1.00, no_travel_includes_edge=False)
SNOW = Scale("in/hr", 0.5, 1.0, 2.0, 3.0, no_travel_includes_edge=False)


@dataclass(frozen=True)
class Weather:
    """Conditions in one place during one hour. Gusts are shown to the user, not scored."""

    wind_mph: float
    rain_in_hr: float
    snow_in_hr: float
    gust_mph: float | None = None


@dataclass(frozen=True)
class Assessment:
    wind: Risk
    rain: Risk
    snow: Risk
    raised_by_load: bool

    @property
    def overall(self) -> Risk:
        """A checkpoint is as risky as its worst condition."""
        return max(self.wind, self.rain, self.snow)


def wind_risk(wind_mph: float, load_lb: float) -> Risk:
    """Wind band after the load rules, which can only raise it."""
    band = WIND.classify(wind_mph)
    if band == Risk.SEVERE and load_lb > HEAVY_LOAD_LB:
        return Risk.NO_TRAVEL
    if band == Risk.HIGH and load_lb > VERY_HEAVY_LOAD_LB:
        return Risk.SEVERE
    return band


def assess(weather: Weather, load_lb: float) -> Assessment:
    wind = wind_risk(weather.wind_mph, load_lb)
    return Assessment(
        wind=wind,
        rain=RAIN.classify(weather.rain_in_hr),
        snow=SNOW.classify(weather.snow_in_hr),
        raised_by_load=wind > WIND.classify(weather.wind_mph),
    )


@dataclass(frozen=True)
class Severity:
    """Risk as a number for the heatmap: the band (0-4) plus the position inside it.

    The whole part always equals the band from `assess`, so a heatmap colour can never
    disagree with a checkpoint that has the same weather.
    """

    wind: float
    rain: float
    snow: float

    @property
    def overall(self) -> float:
        return max(self.wind, self.rain, self.snow)


def severity(weather: Weather, load_lb: float) -> Severity:
    bands = assess(weather, load_lb)
    return Severity(
        wind=bands.wind + WIND.position_in_band(weather.wind_mph),
        rain=bands.rain + RAIN.position_in_band(weather.rain_in_hr),
        snow=bands.snow + SNOW.position_in_band(weather.snow_in_hr),
    )
