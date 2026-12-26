"""Find places by name.

Photon allows search-as-you-type. Nominatim forbids it, so it is only the backup for a name
the user has submitted.
"""

from dataclasses import dataclass

from django.core.cache import cache
from tzfpy import get_tz

from planner.domain.geometry import Point
from planner.errors import PlanError, UpstreamError
from planner.services.http import reading, send_request

PHOTON = "https://photon.komoot.io/api/"
NOMINATIM = "https://nominatim.openstreetmap.org/search"
NORTH_AMERICA = "-170,14,-50,72"  # west, south, east, north
COUNTRIES = {"US": "", "CA": "Canada", "MX": "Mexico"}
LIMIT = 5
CACHE_SECONDS = 7 * 24 * 3600


@dataclass(frozen=True)
class Place:
    label: str
    lat: float
    lon: float

    @property
    def point(self) -> Point:
        return self.lat, self.lon

    @property
    def timezone(self) -> str:
        return timezone_at(self.point)


def timezone_at(point: Point) -> str:
    return get_tz(point[1], point[0]) or "UTC"


def search(text: str) -> list[Place]:
    query = " ".join(text.split()).lower()
    key = "places:" + query.encode().hex()
    if (places := cache.get(key)) is None:
        places = _photon(query)
        cache.set(key, places, CACHE_SECONDS)
    return places


def find(text: str, field: str) -> Place:
    """The best match for text the user typed without picking a suggestion."""
    try:
        matches = search(text)
    except UpstreamError:
        matches = _nominatim(text)
    if not matches:
        message = f'No place called "{text}" in the US, Canada or Mexico. Try a city and state.'
        raise PlanError("place_not_found", message, field)
    return matches[0]


@reading("The place search")
def _photon(query: str) -> list[Place]:
    params = {"q": query, "limit": LIMIT * 2, "lang": "en", "bbox": NORTH_AMERICA}
    response = send_request("The place search", "GET", PHOTON, params=params)
    if response.status_code != 200:
        raise UpstreamError("places_refused", "The place search is not available right now.")
    places: dict[str, Place] = {}
    for feature in response.json()["features"]:
        details = feature["properties"]
        if details.get("countrycode") not in COUNTRIES:
            continue
        lon, lat = feature["geometry"]["coordinates"]
        label = _label(details)
        places.setdefault(label, Place(label, round(lat, 5), round(lon, 5)))
    return list(places.values())[:LIMIT]


def _label(details: dict) -> str:
    street = " ".join(filter(None, (details.get("housenumber"), details.get("street"))))
    parts = (
        details.get("name"),
        street,
        details.get("city"),
        details.get("state"),
        COUNTRIES[details["countrycode"]],
    )
    return ", ".join(dict.fromkeys(filter(None, parts)))


@reading("The place search")
def _nominatim(query: str) -> list[Place]:
    params = {"q": query, "format": "jsonv2", "countrycodes": "us,ca,mx", "limit": 1}
    response = send_request("The place search", "GET", NOMINATIM, min_gap=1.05, params=params)
    if response.status_code != 200:
        return []
    return [
        Place(match["display_name"], round(float(match["lat"]), 5), round(float(match["lon"]), 5))
        for match in response.json()
    ]
