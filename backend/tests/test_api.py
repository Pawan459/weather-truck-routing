"""The whole flow over HTTP, on recorded answers from the real services."""

from datetime import datetime

import httpx
import pytest
from rest_framework.test import APIClient

from planner.domain.risk import Risk, Weather, assess
from planner.services import weather
from planner.services.weather import HOUR, Forecast
from tests.replay import TRIPS

TRIP = TRIPS["cheyenne-laramie"]


def post(path, **changes):
    return APIClient().post(f"/api/{path}", TRIP | changes, format="json")


def weather_everywhere(monkeypatch, forecast_at):
    """Replace the forecast with one computed from the hour since the window began."""

    def fake(points, start, end):
        first = int(start // HOUR) * HOUR
        count = int((end - first) // HOUR) + 3
        hours = [forecast_at(first + i * HOUR) for i in range(count)]
        forecast = Forecast(first, hours, hours, [0.0] * count, [0.0] * count)
        return {weather.place_key(point): forecast for point in points}

    monkeypatch.setattr("planner.plan.get_forecasts", fake)


def test_plan(recorded):
    recorded("cheyenne-laramie")
    response = post("plan")
    assert response.status_code == 200
    plan = response.json()
    assert [route["id"] for route in plan["routes"]] == ["A", "B", "C"]
    assert plan["recommendation"]["route_id"] in {"A", "B", "C"}
    assert len({route["name"] for route in plan["routes"]}) == 3

    for route in plan["routes"]:
        marks = route["checkpoints"]
        assert [mark["mile"] for mark in marks[:-1]] == [10 * i for i in range(len(marks) - 1)]
        assert marks[-1]["mile"] == route["miles"]
        assert sum(route["miles_by_risk"]) == pytest.approx(route["miles"], abs=0.3)
        etas = [mark["eta"]["at"] for mark in marks]
        assert etas == sorted(etas)
        assert etas[-1] - etas[0] == pytest.approx(route["travel_minutes"] * 60, abs=60)
        for mark in marks:
            seen = Weather(mark["wind"]["value"], mark["rain"]["value"], mark["snow"]["value"])
            assert mark["risk"] == assess(seen, TRIP["load_lb"]).overall
        assert route["worst_risk"] == max(mark["risk"] for mark in marks)


def test_checkpoint_weather_matches_the_raw_upstream_answer(recorded):
    """Follow one checkpoint back to the recorded Open-Meteo JSON without using our own code."""
    recording = recorded("cheyenne-laramie")
    mark = post("plan").json()["routes"][0]["checkpoints"][2]
    lon, lat = mark["position"]
    for key, saved in recording.answers.items():
        if "api.open-meteo.com" not in key:
            continue
        query = dict(part.split("=", 1) for part in key.split("?")[1].split("&"))
        places = zip(query["latitude"].split("%2C"), query["longitude"].split("%2C"), strict=True)
        spots = [(float(a), float(b)) for a, b in places]
        if (round(lat, 2), round(lon, 2)) in spots:
            hourly = saved["body"][spots.index((round(lat, 2), round(lon, 2)))]["hourly"]
            break
    during = max(i for i, t in enumerate(hourly["time"]) if t <= mark["eta"]["at"])
    nearest = min(
        range(len(hourly["time"])), key=lambda i: abs(hourly["time"][i] - mark["eta"]["at"])
    )
    assert mark["wind"]["value"] == hourly["wind_speed_10m"][nearest]
    assert mark["snow"]["value"] == hourly["snowfall"][during + 1]
    assert mark["rain"]["value"] == pytest.approx(
        hourly["rain"][during + 1] + hourly["showers"][during + 1], abs=0.001
    )


def test_heatmap_has_49_hours_for_every_node(recorded):
    recorded("cheyenne-laramie")
    response = post("heatmap")
    assert response.status_code == 200
    heatmap = response.json()
    assert len(heatmap["times"]) == 49
    for layer in heatmap["layers"].values():
        assert len(layer) == len(heatmap["nodes"])
        assert {len(hours) for hours in layer} == {49}
        assert all(0 <= value < 250 for hours in layer for value in hours)


def test_heatmap_first_frame_and_truck_track_line_up(recorded):
    recording = recorded("cheyenne-laramie")
    plan, heatmap = post("plan").json(), post("heatmap").json()
    assert heatmap["times"][0]["at"] == int(recording.now // HOUR * HOUR)
    route = plan["routes"][0]
    assert len(route["truck_by_hour"]) == 49
    assert route["truck_by_hour"][0] == route["checkpoints"][0]["position"]
    assert route["truck_by_hour"][-1] == route["checkpoints"][-1]["position"]


def test_no_route_is_recommended_in_a_storm_and_a_later_time_is_offered(recorded, monkeypatch):
    recording = recorded("cheyenne-laramie")
    clears = recording.now + 5.5 * HOUR
    weather_everywhere(monkeypatch, lambda moment: 60.0 if moment < clears else 10.0)
    plan = post("plan").json()
    assert plan["recommendation"]["route_id"] is None
    assert "Do not dispatch" in plan["recommendation"]["reason"]
    assert plan["recommendation"]["later"]["departure"]["at"] == int(recording.now) + 6 * HOUR
    assert all(route["worst_risk"] == Risk.NO_TRAVEL for route in plan["routes"])


def test_a_storm_that_does_not_clear_offers_no_departure(recorded, monkeypatch):
    recorded("cheyenne-laramie")
    weather_everywhere(monkeypatch, lambda moment: 60.0)
    assert post("plan").json()["recommendation"]["later"] is None


def test_the_load_reaches_the_wind_rules(recorded, monkeypatch):
    recorded("cheyenne-laramie")
    weather_everywhere(monkeypatch, lambda moment: 40.0)
    heavy = post("plan", load_lb=42_000).json()["routes"][0]
    assert heavy["worst_risk"] == Risk.SEVERE
    assert heavy["checkpoints"][0]["raised_by_load"]


def test_local_times_carry_the_zone(recorded):
    recorded("cheyenne-laramie")
    eta = post("plan").json()["routes"][0]["checkpoints"][0]["eta"]
    assert eta["zone"] == "MST"
    assert datetime.fromisoformat(eta["local"] + "-07:00").timestamp() == eta["at"] // 60 * 60


@pytest.mark.parametrize(
    ("changes", "status", "field"),
    [
        ({"destination": TRIP["origin"]}, 422, "destination"),
        ({"departure": "2020-01-01T08:00"}, 422, "departure"),
        ({"departure": "tomorrow"}, 400, "departure"),
        ({"load_lb": -1}, 400, "load_lb"),
        ({"load_lb": 80_001}, 400, "load_lb"),
        ({"interval_miles": 5}, 400, "interval_miles"),
        ({"origin": {"label": ""}}, 400, "origin"),
        ({"origin": {"label": "x", "lat": 40}}, 400, "origin"),
        ({"origin": {"label": "x", "lat": 400, "lon": 0}}, 400, "origin"),
    ],
)
def test_bad_input_names_the_field(recorded, changes, status, field):
    recorded("cheyenne-laramie")
    response = post("plan", **changes)
    assert (response.status_code, response.json()["field"]) == (status, field)
    assert response.json()["message"]


def test_a_long_trip_widens_the_interval_and_says_so(recorded, monkeypatch):
    recorded("cheyenne-laramie")
    monkeypatch.setattr("planner.plan.MAX_WEATHER_LOOKUPS", 12)
    weather_everywhere(monkeypatch, lambda moment: 10.0)
    plan = post("plan").json()
    assert plan["trip"]["interval_miles"] == 25
    assert plan["notices"][0].startswith("Weather is sampled every 25 miles.")


def test_a_trip_that_outlasts_the_forecast_is_refused(recorded, monkeypatch):
    recording = recorded("cheyenne-laramie")
    monkeypatch.setattr("planner.plan.forecast_end", lambda: recording.now + 2 * HOUR)
    assert post("plan").json()["code"] == "past_forecast"


def test_a_refused_place_search_uses_the_backup_and_is_not_remembered(monkeypatch):
    from planner.services import places

    cheyenne = {"display_name": "Cheyenne", "lat": "41.14", "lon": "-104.82"}
    asked = []

    def reply(service, method, url, **options):
        asked.append(url)
        if url == places.PHOTON:
            return httpx.Response(403, text="<html>")
        return httpx.Response(200, json=[cheyenne])

    monkeypatch.setattr(places, "send_request", reply)
    for _ in range(2):
        assert places.find("Cheyenne", "origin").lat == 41.14
    assert asked == [places.PHOTON, places.NOMINATIM] * 2


def test_an_unknown_place_is_explained(monkeypatch):
    monkeypatch.setattr("planner.services.places._photon", lambda query: [])
    response = post("plan")
    assert response.status_code == 422
    assert response.json()["code"] == "place_not_found"
    assert response.json()["field"] == "origin"


def test_place_search(recorded):
    recorded("cheyenne-laramie")
    places = APIClient().get("/api/places", {"q": "cheyenne"}).json()["places"]
    assert places[0]["label"] == "Cheyenne, Wyoming"
    assert APIClient().get("/api/places", {"q": "c"}).json() == {"places": []}
