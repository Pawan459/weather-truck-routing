"""One polite HTTP client for every upstream service."""

import threading
import time
from contextlib import contextmanager
from urllib.parse import urlsplit

import httpx
from django.conf import settings
from django.core.cache import cache

from planner.errors import UpstreamError

_client = httpx.Client(
    timeout=httpx.Timeout(20, connect=5),
    headers={"User-Agent": f"{settings.CLIENT_ID}/1.0", "X-Client-Id": settings.CLIENT_ID},
)
RETRY_PAUSES = (0.7, 2.0)
# These count requests a second by address, so they are asked from our own, not from the edge.
OWN_LIMIT = {"valhalla1.openstreetmap.de", "router.project-osrm.org"}
_booking = threading.Lock()
_next_turn: dict[str, float] = {}


@contextmanager
def reading(service: str):
    """An answer of the wrong shape is the service's failure, not ours."""
    try:
        yield
    except (ValueError, LookupError, TypeError, AttributeError) as error:
        raise UpstreamError(
            "bad_answer", f"{service} sent an answer we cannot read. Try again."
        ) from error


def send_request(
    service: str,
    method: str,
    url: str,
    min_gap: float = 0,
    retry_pauses: tuple[float, ...] = RETRY_PAUSES,
    **kwargs,
) -> httpx.Response:
    """Send a request, waiting so calls to one host start at least `min_gap` seconds apart.

    Dropped connections and 5xx answers are tried again after a pause. 4xx answers are
    returned, because only the caller knows what they mean.
    """
    host = urlsplit(url).netloc
    if settings.EDGE_URL and method == "GET" and host not in OWN_LIMIT:
        url = url.replace("https://", f"{settings.EDGE_URL}/out/", 1)
        kwargs["headers"] = {"X-Edge-Key": settings.EDGE_KEY}
    for pause in (0, *retry_pauses):
        time.sleep(pause)
        _wait_for_turn(host, min_gap)
        try:
            response = _client.request(method, url, **kwargs)
        except httpx.TimeoutException as error:
            raise UpstreamError(
                "timeout", f"{service} took too long to answer. Try again."
            ) from error
        except httpx.HTTPError:
            failure = UpstreamError("unreachable", f"{service} cannot be reached. Try again.")
            continue
        if response.status_code == 429:
            raise _busy(service, response)
        if response.status_code < 500:
            return response
        failure = UpstreamError("unavailable", f"{service} is not available right now. Try again.")
    raise failure


def _busy(service: str, response: httpx.Response) -> UpstreamError:
    wait = response.headers.get("Retry-After", "")
    # Open-Meteo names the limit in its answer: minutely, hourly or daily.
    long = any(limit in response.text.lower() for limit in ("hourly", "daily"))
    seconds = int(wait) if wait.isdigit() else 3600 if long else 60
    when = "in a minute" if seconds <= 90 else "later"
    message = f"{service} has reached its free limit. Try again {when}."
    return UpstreamError("busy", message, retry_after=seconds)


def _wait_for_turn(host: str, min_gap: float) -> None:
    if not min_gap:
        return
    # Redis knows the calls of every process. Without it, this one spaces out its own.
    wait = cache.book_turn(host, min_gap) if settings.REDIS_URL else None
    if wait is None:
        with _booking:
            now = time.monotonic()
            turn = max(now, _next_turn.get(host, 0))
            _next_turn[host] = turn + min_gap
        wait = turn - now
    time.sleep(wait)
