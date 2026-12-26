"""Time real trips against the live services: uv run python -m tests.benchmark

Prints one Markdown table row per trip. It makes about 30 calls to free services, so run it rarely.
"""

import os
import time
from collections import Counter

import django

PLACES = {
    "Medford": (42.32652, -122.87559),
    "Redding": (40.58654, -122.39168),
    "Denver": (39.73924, -104.98486),
    "Salt Lake City": (40.75962, -111.88675),
    "Chicago": (41.87556, -87.62442),
    "Dallas": (32.77627, -96.79686),
}
TRIPS = [("Medford", "Redding"), ("Denver", "Salt Lake City"), ("Chicago", "Dallas")]


def main() -> None:
    from planner import api, plan
    from planner.services import http
    from planner.services.places import Place

    spent = Counter()

    def timed(work, name_of):
        def run(*args, **kwargs):
            start = time.perf_counter()
            try:
                return work(*args, **kwargs)
            finally:
                spent[name_of(*args)] += time.perf_counter() - start

        return run

    http._wait_for_turn = timed(http._wait_for_turn, lambda *_: "pause")
    http._client.request = timed(
        http._client.request, lambda _, url: "weather" if "open-meteo" in url else "routing"
    )
    make = timed(lambda trip: api.plan_json(plan.make_plan(trip)), lambda _: "plan")
    heat = timed(lambda trip: plan.make_heatmap(trip), lambda _: "heatmap")

    print("| Trip | Miles | First plan | Routing | Pause | Weather | Our code | Again | Heatmap |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for origin, destination in TRIPS:
        ends = [Place(name, *PLACES[name]) for name in (origin, destination)]
        trip = plan.Trip(*ends, time.time(), 42_000, 25, True)
        spent.clear()
        miles = make(trip)["routes"][0]["miles"]
        first = Counter(spent)
        ours = first["plan"] - first["routing"] - first["pause"] - first["weather"]
        make(trip)
        heat(trip)
        seconds = [first["plan"], first["routing"], first["pause"], first["weather"], ours]
        seconds += [spent["plan"] - first["plan"], spent["heatmap"]]
        cells = " | ".join(f"{value:.1f} s" for value in seconds)
        print(f"| {origin} to {destination} | {miles:.0f} | {cells} |")


if __name__ == "__main__":
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    django.setup()
    main()
