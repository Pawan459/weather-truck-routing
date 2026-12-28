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

from bisect import bisect_right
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


@dataclass(frozen=True)
class Scale:
    """The lower edge of each band above Low for one kind of weather."""

    unit: str
    edges: tuple[float, float, float, float]  # Moderate, High, Severe, No Travel
    no_travel_includes_edge: bool

    def classify(self, value: float) -> Risk:
        if value == self.edges[-1] and not self.no_travel_includes_edge:
            return Risk.SEVERE
        return Risk(bisect_right(self.edges, value))  # how many edges the value has reached

    def position_in_band(self, value: float) -> float:
        """How far a value sits through its own band, from 0 up to (not including) 1."""
        band = self.classify(value)
        lower = (0.0, *self.edges)[band]
        upper = (*self.edges, self.edges[-1] * 1.5)[band]
        return min((value - lower) / (upper - lower), 0.999)


WIND = Scale("mph", (25, 35, 45, 55), no_travel_includes_edge=True)
RAIN = Scale("in/hr", (0.10, 0.25, 0.50, 1.00), no_travel_includes_edge=False)
SNOW = Scale("in/hr", (0.5, 1.0, 2.0, 3.0), no_travel_includes_edge=False)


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


def wind_edges(load_lb: float) -> list[float]:
    """Where each band above Low starts with this load. A band the load rules skip has no width."""
    return [
        next(edge for edge in WIND.edges if wind_risk(edge, load_lb) >= band)
        for band in Risk
        if band > Risk.LOW
    ]


def assess(weather: Weather, load_lb: float) -> Assessment:
    wind = wind_risk(weather.wind_mph, load_lb)
    return Assessment(
        wind=wind,
        rain=RAIN.classify(weather.rain_in_hr),
        snow=SNOW.classify(weather.snow_in_hr),
        raised_by_load=wind > WIND.classify(weather.wind_mph),
    )


def severity(weather: Weather, load_lb: float) -> dict[str, float]:
    """Risk for each heatmap layer: the band (0-4) plus how far into the band the value is.

    The whole part always equals the band from `assess`, so a heatmap colour can never
    disagree with a checkpoint that has the same weather.
    """
    wind, rain, snow = weather.wind_mph, weather.rain_in_hr, weather.snow_in_hr
    layers = {
        "wind": wind_risk(wind, load_lb) + WIND.position_in_band(wind),
        "rain": RAIN.classify(rain) + RAIN.position_in_band(rain),
        "snow": SNOW.classify(snow) + SNOW.position_in_band(snow),
    }
    return {"overall": max(layers.values()), **layers}
