"""Find places by name.

Photon allows search-as-you-type. Nominatim forbids it, so it is only the backup for a name
the user has submitted. While somebody types, Open-Meteo's list of towns is the backup.
"""

from dataclasses import dataclass

from django.core.cache import cache
from tzfpy import get_tz

from planner.domain.geometry import Point
from planner.errors import PlanError, UpstreamError
from planner.services.http import reading, send_request

SERVICE = "The place search"
PHOTON = "https://photon.komoot.io/api/"
TOWNS = "https://geocoding-api.open-meteo.com/v1/search"
NOMINATIM = "https://nominatim.openstreetmap.org/search"
NORTH_AMERICA = "-170,14,-50,72"  # west, south, east, north
COUNTRIES = {"US": "", "CA": "Canada", "MX": "Mexico"}
LIMIT = 5
CACHE_SECONDS = 7 * 24 * 3600
PHOTON_REST_SECONDS = 60  # after a failure, so that not every key pressed waits for it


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


def suggest(text: str) -> list[Place]:
    """Places for text that is still being typed."""
    if not cache.get("photon-rests"):
        try:
            return search(text)
        except UpstreamError:
            cache.set("photon-rests", True, PHOTON_REST_SECONDS)
    return _towns(text.split(",")[0].strip())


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


@reading(SERVICE)
def _photon(query: str) -> list[Place]:
    params = {"q": query, "limit": LIMIT * 2, "lang": "en", "bbox": NORTH_AMERICA}
    response = send_request(SERVICE, "GET", PHOTON, params=params, timeout=5, retry_pauses=())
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


@reading(SERVICE)
def _towns(query: str) -> list[Place]:
    params = {"name": query, "count": 30, "language": "en"}
    response = send_request(SERVICE, "GET", TOWNS, params=params, timeout=5)
    towns: dict[str, Place] = {}
    for match in response.json().get("results", []):
        if match["country_code"] in COUNTRIES and match["feature_code"].startswith("PPL"):
            parts = (match["name"], match.get("admin1"), COUNTRIES[match["country_code"]])
            label = ", ".join(filter(None, parts))
            towns.setdefault(
                label, Place(label, round(match["latitude"], 5), round(match["longitude"], 5))
            )
    return list(towns.values())[:LIMIT]


@reading(SERVICE)
def _nominatim(query: str) -> list[Place]:
    params = {"q": query, "format": "jsonv2", "countrycodes": "us,ca,mx", "limit": 1}
    response = send_request(SERVICE, "GET", NOMINATIM, min_gap=1.05, params=params)
    return [
        Place(match["display_name"], round(float(match["lat"]), 5), round(float(match["lon"]), 5))
        for match in response.json()
    ]
