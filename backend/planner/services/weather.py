"""Hourly forecasts from Open-Meteo, in US units.

Two details decide whether a checkpoint gets the right hour:

* All times are UTC seconds. Time zones only matter when a time is shown to a person.
* Open-Meteo stamps wind at a moment, but rain and snow as the total of the hour *before*
  the stamp. For a truck arriving at 14:20 the rain that matters fell from 14:00 to 15:00,
  which is the value stamped 15:00.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from math import ceil
from time import time

from django.conf import settings
from django.core.cache import cache

from planner.domain.geometry import Point
from planner.domain.risk import Weather
from planner.domain.schedule import HOUR
from planner.errors import UpstreamError
from planner.services.http import reading, send_request

SERVICE = "The weather service"
FORECAST_DAYS = 16
PLACES_PER_CALL = 100
CACHE_SECONDS = 30 * 60
DAY = 24 * HOUR
WINDOW = 4 * DAY

# The unit each value must arrive in. Asking is not enough: we check the answer too.
UNITS = {
    "wind_speed_10m": "mp/h",
    "wind_gusts_10m": "mp/h",
    "rain": "inch",
    "showers": "inch",
    "snowfall": "inch",
}


@dataclass(frozen=True)
class Forecast:
    """Hourly values for one place, starting at `start` (UTC seconds, on the hour)."""

    start: int
    wind: list[float | None]
    gusts: list[float | None]
    rain: list[float | None]  # large-scale rain plus showers, inches in the hour before
    snow: list[float | None]  # inches in the hour before

    def at(self, moment: float) -> Weather | None:
        """Weather when the truck is there, or None if the forecast does not reach that far."""
        hour = int((moment - self.start) // HOUR)
        nearest = int((moment - self.start + HOUR / 2) // HOUR)
        if hour < 0 or hour + 1 >= len(self.wind):
            return None
        wind, rain, snow = self.wind[nearest], self.rain[hour + 1], self.snow[hour + 1]
        if wind is None or rain is None or snow is None:
            return None
        return Weather(wind, rain, snow, self.gusts[hour + 1])


def place_key(point: Point) -> Point:
    """Two decimals is within half a mile, far finer than any forecast grid."""
    return round(point[0], 2), round(point[1], 2)


def get_forecasts(points: Iterable[Point], start: float, end: float) -> dict[Point, Forecast]:
    """Forecasts covering `start` to `end`, keyed by `place_key`. Known places come from cache.

    Hours are fetched in whole four-day windows. Moving the departure within a day then needs
    no new lookups, and the heatmap and the checkpoints can share them.
    """
    first = int(start // DAY) * DAY
    windows = ceil((end + 2 * HOUR - first) / WINDOW)
    last = min(first + windows * WINDOW, forecast_end())
    places = list(dict.fromkeys(map(place_key, points)))
    keys = {place: f"weather:{place[0]}:{place[1]}:{first}:{last}" for place in places}
    cached = cache.get_many(keys.values())
    found = {place: cached[key] for place, key in keys.items() if key in cached}
    missing = [place for place in places if place not in found]
    for i in range(0, len(missing), PLACES_PER_CALL):
        fresh = _fetch(missing[i : i + PLACES_PER_CALL], first, last)
        found |= fresh
        # A gap may be filled at the next try, so only whole forecasts are kept.
        whole = {keys[p]: f for p, f in fresh.items() if None not in (*f.wind, *f.rain, *f.snow)}
        cache.set_many(whole, CACHE_SECONDS)
    return found


def forecast_end() -> int:
    """The last hour the service forecasts, in UTC seconds."""
    today = int(time() // DAY) * DAY
    return today + FORECAST_DAYS * DAY - HOUR


@reading(SERVICE)
def _fetch(places: list[Point], first: int, last: int) -> dict[Point, Forecast]:
    params = {
        "latitude": ",".join(str(lat) for lat, _ in places),
        "longitude": ",".join(str(lon) for _, lon in places),
        "hourly": ",".join(UNITS),
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "timeformat": "unixtime",
        "timezone": "GMT",
        "start_hour": _utc_hour(first),
        "end_hour": _utc_hour(last),
    }
    if settings.OPEN_METEO_KEY:
        params["apikey"] = settings.OPEN_METEO_KEY
    response = send_request(SERVICE, "GET", settings.OPEN_METEO_URL, params=params)
    if response.status_code != 200:
        raise UpstreamError(
            "weather_refused", f"{SERVICE} could not answer for this trip. Try again."
        )
    answer = response.json()
    answers = answer if isinstance(answer, list) else [answer]
    return dict(zip(places, map(_read, answers), strict=True))


def _read(place: dict) -> Forecast:
    units, hourly = place["hourly_units"], place["hourly"]
    wrong = {name: units.get(name) for name, unit in UNITS.items() if units.get(name) != unit}
    if wrong:
        raise UpstreamError("weather_units", f"{SERVICE} answered in unexpected units: {wrong}.")
    # The service gives three decimals. Rounding the sum keeps 0.01 + 0.09 at exactly 0.10,
    # where the Moderate band starts, instead of 0.09999999999999999.
    rain = [
        None if steady is None else round(steady + (showers or 0), 3)
        for steady, showers in zip(hourly["rain"], hourly["showers"], strict=True)
    ]
    return Forecast(
        hourly["time"][0],
        hourly["wind_speed_10m"],
        hourly["wind_gusts_10m"],
        rain,
        hourly["snowfall"],
    )


def _utc_hour(moment: int) -> str:
    return datetime.fromtimestamp(moment, UTC).strftime("%Y-%m-%dT%H:%M")
