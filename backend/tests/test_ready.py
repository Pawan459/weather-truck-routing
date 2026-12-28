"""Finished answers are given again without working, and Redis may go away at any time."""

import httpx
import pytest
from django.core.cache import cache
from django.core.wsgi import get_wsgi_application
from django.test import RequestFactory

from config.edge import EdgeOnly
from config.ready import ReadyAnswers, keep_for
from config.shared_cache import Packed, SharedCache
from planner.services import http, routing
from tests.replay import TRIPS

TRIP = TRIPS["cheyenne-laramie"]


@pytest.fixture
def ask():
    app = ReadyAnswers(get_wsgi_application())

    def call(path, trip=TRIP, app=app, **headers):
        environ = RequestFactory().get(path, trip, **headers).environ
        answer = {}
        body = app(environ, lambda status, sent, *_: answer.update(status=status, headers=sent))
        return answer["status"], dict(answer["headers"]), b"".join(body)

    return call


def test_a_repeated_trip_comes_from_memory_word_for_word(recording, ask):
    first, again = ask("/api/plan"), ask("/api/plan")
    assert first[1]["Server-Timing"].startswith("worked-out")
    assert again[1]["Server-Timing"].startswith("memory")
    assert again[2] == first[2]
    assert again[1]["Content-Security-Policy"] == first[1]["Content-Security-Policy"]


def test_another_process_finds_it_in_the_shared_cache(recording, ask):
    first = ask("/api/plan")
    other = ask("/api/plan", app=ReadyAnswers(None))  # it has no app to ask
    assert other[1]["Server-Timing"].startswith("shared")
    assert other[2] == first[2]


def test_a_changed_trip_and_another_encoding_are_other_answers(recording, ask):
    ask("/api/plan")
    assert ask("/api/plan", TRIP | {"load": 25_000})[1]["Server-Timing"].startswith("worked-out")
    zipped = ask("/api/plan", HTTP_ACCEPT_ENCODING="gzip")
    assert zipped[1]["Content-Encoding"] == "gzip"


def test_an_answer_counts_down_and_then_ends(recording, ask, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr("config.ready.time", lambda: clock[0])
    assert ask("/api/plan")[1]["Cache-Control"] == keep_for(300)
    clock[0] += 200
    assert ask("/api/plan")[1]["Cache-Control"] == keep_for(100)
    clock[0] += 100
    assert ask("/api/plan")[1]["Server-Timing"].startswith("worked-out")


def test_errors_and_health_are_never_kept(recording, ask):
    for path, trip in (("/api/plan", TRIP | {"load": -1}), ("/api/health", {})):
        for _ in range(2):
            headers = ask(path, trip)[1]
            assert headers["Server-Timing"].startswith("worked-out")
            assert headers["Cache-Control"] == "no-store"


def test_without_redis_everything_is_a_miss_and_nothing_fails(monkeypatch):
    shared = SharedCache("redis://localhost:1", {"OPTIONS": {"serializer": Packed()}})
    monkeypatch.setattr(SharedCache, "_resting_until", 0.0)
    shared.set("a", 1)
    assert SharedCache._resting_until > 0  # and it is not asked again for a while
    assert shared.get("a", "none") == "none"
    assert shared.get_many(["a"]) == {}
    assert shared.set_many({"a": 1}) == []
    assert shared.book_turn("host", 1) is None


def test_what_is_packed_comes_back(recording):
    value = {"points": [(41.1, -104.8)] * 1000}
    assert Packed().loads(Packed().dumps(value)) == value
    assert len(Packed().dumps(value)) < 200
    assert cache.get("nothing") is None


def test_only_the_edge_gets_through_and_it_names_the_visitor():
    seen = {}

    def app(environ, start_response):
        seen.update(environ)
        start_response("200 OK", [])
        return []

    def status(path="/api/plan", **headers):
        answer = []
        environ = RequestFactory().get(path, **headers).environ
        EdgeOnly(app, "secret")(environ, lambda status, sent: answer.append(status))
        return answer[0]

    assert status() == status(HTTP_X_EDGE_KEY="wrong") == "403 Forbidden"
    assert status("/api/health") == "200 OK"
    forged = {"HTTP_X_FORWARDED_FOR": "192.0.2.1", "HTTP_X_VISITOR": "203.0.113.7"}
    assert status(HTTP_X_EDGE_KEY="secret", **forged) == "200 OK"
    assert seen["HTTP_X_FORWARDED_FOR"] == "203.0.113.7"


def test_weather_goes_out_through_the_edge_and_routing_does_not(settings, monkeypatch):
    settings.EDGE_URL, settings.EDGE_KEY = "https://edge.example", "secret"
    asked = []

    def answer(request):
        asked.append((str(request.url), request.headers.get("X-Edge-Key")))
        return httpx.Response(200)

    monkeypatch.setattr(http, "_client", httpx.Client(transport=httpx.MockTransport(answer)))
    http.send_request("x", "GET", "https://api.open-meteo.com/v1/forecast", params={"a": 1})
    http.send_request("x", "GET", f"{routing.OSRM}/table")
    assert asked == [
        ("https://edge.example/out/api.open-meteo.com/v1/forecast?a=1", "secret"),
        (f"{routing.OSRM}/table", None),
    ]
