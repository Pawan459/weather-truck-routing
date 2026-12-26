"""The right hour, the right unit."""

import httpx
import pytest

from planner.errors import UpstreamError
from planner.services import http, weather
from planner.services.weather import HOUR, Forecast, get_forecasts

START = 1_800_000_000 // HOUR * HOUR
FORECAST = Forecast(
    start=START,
    wind=[10, 20, 30, 40],
    gusts=[11, 21, 31, 41],
    rain=[0.0, 0.1, 0.2, 0.3],
    snow=[0.0, 1.0, 2.0, 3.0],
)


def test_wind_comes_from_the_nearest_hour():
    assert FORECAST.at(START + 1 * HOUR + 20 * 60).wind_mph == 20
    assert FORECAST.at(START + 1 * HOUR + 40 * 60).wind_mph == 30


def test_rain_and_snow_come_from_the_hour_the_truck_is_in():
    # Arriving at 01:20, the rain that fell from 01:00 to 02:00 is stamped 02:00.
    during = FORECAST.at(START + 1 * HOUR + 20 * 60)
    assert (during.rain_in_hr, during.snow_in_hr, during.gust_mph) == (0.2, 2.0, 31)
    assert FORECAST.at(START + 1 * HOUR).rain_in_hr == 0.2
    assert FORECAST.at(START + 1 * HOUR - 1).rain_in_hr == 0.1


def test_there_is_no_answer_outside_the_forecast():
    assert FORECAST.at(START - 1) is None
    assert FORECAST.at(START + 3 * HOUR) is None


def test_a_missing_value_is_never_treated_as_calm():
    gap = Forecast(START, [10, None, 30], [1, 1, 1], [0, 0, 0], [0, 0, 0])
    assert gap.at(START + HOUR) is None


def test_a_forecast_with_a_gap_is_asked_for_again(monkeypatch):
    gap = httpx.Response(200, json=answer(rain=[0.0, None, 0.0]))
    requests = upstream(monkeypatch, gap, httpx.Response(200, json=answer()))
    for _ in range(3):
        found = get_forecasts([(40, -100)], START, START + HOUR)
    assert len(requests) == 2
    assert None not in found[(40, -100)].rain


def answer(units=None, **hourly):
    hours = [START // 86400 * 86400 + i * HOUR for i in range(3)]
    values = {name: [0.0, 0.0, 0.0] for name in weather.UNITS} | hourly
    return {"hourly_units": units or weather.UNITS, "hourly": {"time": hours, **values}}


def upstream(monkeypatch, *responses):
    """Answer upstream calls in order and collect the requests."""
    requests, queue = [], list(responses)

    def reply(request):
        requests.append(request)
        response = queue.pop(0)
        if isinstance(response, Exception):
            raise response
        return response

    monkeypatch.setattr(http, "_client", httpx.Client(transport=httpx.MockTransport(reply)))
    return requests


def test_units_are_requested_and_showers_count_as_rain(monkeypatch):
    body = answer(rain=[0.1, 0.2, 0.3], showers=[0.0, 0.5, 0.0])
    requests = upstream(monkeypatch, httpx.Response(200, json=body))
    found = get_forecasts([(40.001, -100.001)], START, START + HOUR)
    params = requests[0].url.params
    assert params["wind_speed_unit"] == "mph"
    assert params["precipitation_unit"] == "inch"
    assert params["timezone"] == "GMT"
    assert found[(40.0, -100.0)].rain == pytest.approx([0.1, 0.7, 0.3])


def test_adding_showers_never_moves_a_value_off_a_band_edge(monkeypatch):
    assert 0.01 + 0.09 < 0.1  # what plain addition gives
    body = answer(rain=[0.01, 0.0, 0.0], showers=[0.09, 0.0, 0.0])
    upstream(monkeypatch, httpx.Response(200, json=body))
    assert get_forecasts([(40, -100)], START, START + HOUR)[(40, -100)].rain[0] == 0.1


def test_an_answer_in_the_wrong_unit_is_refused(monkeypatch):
    body = answer(units={**weather.UNITS, "snowfall": "cm"})
    upstream(monkeypatch, httpx.Response(200, json=body))
    with pytest.raises(UpstreamError) as error:
        get_forecasts([(40, -100)], START, START + HOUR)
    assert error.value.code == "weather_units"


def test_known_places_are_not_fetched_again(monkeypatch):
    requests = upstream(
        monkeypatch, httpx.Response(200, json=answer()), httpx.Response(200, json=answer())
    )
    get_forecasts([(40, -100)], START, START + HOUR)
    get_forecasts([(40, -100), (41, -100)], START + HOUR, START + 2 * HOUR)
    assert requests[1].url.params["latitude"] == "41"


def test_a_brief_outage_is_retried(monkeypatch):
    requests = upstream(
        monkeypatch,
        httpx.Response(503),
        httpx.ConnectError("refused"),
        httpx.Response(200, json=answer()),
    )
    assert get_forecasts([(40, -100)], START, START + HOUR)
    assert len(requests) == 3


def test_a_spent_daily_allowance_does_not_promise_a_minute(monkeypatch):
    reason = "Daily API request limit exceeded. Please try again tomorrow."
    upstream(monkeypatch, httpx.Response(429, json={"error": True, "reason": reason}))
    with pytest.raises(UpstreamError) as error:
        get_forecasts([(40, -100)], START, START + HOUR)
    assert error.value.retry_after == 3600
    assert error.value.message.endswith("Try again later.")


@pytest.mark.parametrize(
    ("responses", "code"),
    [
        ([httpx.Response(503)] * 3, "unavailable"),
        ([httpx.ReadTimeout("slow")], "timeout"),
        ([httpx.Response(429, headers={"Retry-After": "42"})], "busy"),
        ([httpx.Response(400, json={"error": True})], "weather_refused"),
        ([httpx.Response(200, text="<html>")], "bad_answer"),
        ([httpx.Response(200, json=[])], "bad_answer"),
    ],
)
def test_failures_are_named(monkeypatch, responses, code):
    upstream(monkeypatch, *responses)
    with pytest.raises(UpstreamError) as error:
        get_forecasts([(40, -100)], START, START + HOUR)
    assert error.value.code == code
    assert error.value.retry_after == (42 if code == "busy" else None)
