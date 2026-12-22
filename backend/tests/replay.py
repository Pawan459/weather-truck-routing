"""Record real upstream answers once, then replay them in tests.

Record:  python -m tests.replay record cheyenne-laramie
Serve:   python -m tests.replay serve cheyenne-laramie   (for the browser test)
"""

import gzip
import json
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from time import time

import httpx

FOLDER = Path(__file__).parent / "recordings"

TRIPS = {
    "cheyenne-laramie": {
        "origin": {"label": "Cheyenne, Wyoming"},
        "destination": {"label": "Laramie, Wyoming"},
        "load_lb": 42_000,
        "interval_miles": 10,
    },
}


@dataclass
class Recording:
    now: float
    answers: dict[str, dict] = field(default_factory=dict)

    def save(self, name: str) -> None:
        content = json.dumps({"now": self.now, "answers": self.answers}).encode()
        (FOLDER / f"{name}.json.gz").write_bytes(gzip.compress(content, mtime=0))

    @classmethod
    def load(cls, name: str) -> Recording:
        return cls(**json.loads(gzip.decompress((FOLDER / f"{name}.json.gz").read_bytes())))


def offline_client() -> httpx.Client:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise AssertionError(f"Unexpected network call: {_key(request)[:300]}")

    return httpx.Client(transport=httpx.MockTransport(refuse))


def install(name: str, set_attribute) -> Recording:
    recording = Recording.load(name)

    def answer(request: httpx.Request) -> httpx.Response:
        found = recording.answers.get(_key(request))
        assert found, f"Not in the recording: {_key(request)[:300]}"
        return httpx.Response(found["status"], json=found["body"])

    _install(httpx.Client(transport=httpx.MockTransport(answer)), recording.now, set_attribute)
    return recording


def _install(client: httpx.Client, now: float, set_attribute) -> None:
    import planner.plan
    import planner.services.http
    import planner.services.routing
    import planner.services.weather

    set_attribute(planner.services.http, "_client", client)
    set_attribute(planner.services.routing, "MIN_GAP", 0)
    set_attribute(planner.plan, "time", lambda: now)
    set_attribute(planner.services.weather, "time", lambda: now)


def _key(request: httpx.Request) -> str:
    return f"{request.method} {request.url} {request.content.decode()}"


def _record(name: str) -> None:
    from rest_framework.test import APIClient

    from planner.services import http

    recording = Recording(now=time())
    real = http._client

    def keep(request: httpx.Request) -> httpx.Response:
        response = real.send(request)
        body = response.json()
        recording.answers[_key(request)] = {"status": response.status_code, "body": body}
        return httpx.Response(response.status_code, json=body)

    client = httpx.Client(transport=httpx.MockTransport(keep), headers=real.headers)
    _install(client, recording.now, setattr)
    import planner.services.routing

    planner.services.routing.MIN_GAP = 1.05  # recording talks to the real servers
    api = APIClient(HTTP_HOST="localhost")
    for path in ("/api/plan", "/api/heatmap"):
        response = api.post(path, TRIPS[name], format="json")
        assert response.status_code == 200, response.content
    for text in ("cheyenne", "laramie"):
        api.get("/api/places", {"q": text})
    recording.save(name)


def _serve(name: str) -> None:
    from django.core.management import call_command

    install(name, setattr)
    call_command("runserver", "0.0.0.0:8000", "--noreload")


if __name__ == "__main__":
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    os.environ.setdefault("DEBUG", "1")
    import django

    django.setup()
    {"record": _record, "serve": _serve}[sys.argv[1]](sys.argv[2])
