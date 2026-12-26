"""Each preference must decide only when every one before it is level."""

from planner.domain.recommend import RouteScore, recommend, score
from planner.domain.risk import Risk


def route(name, severe=0.0, high=0.0, average=0.0, minutes=600, blocked=0.0):
    return RouteScore(blocked > 0, blocked, severe, high, average, minutes, name)


def test_fewest_severe_miles_beats_everything_after_it():
    result = recommend([route("A", severe=25, minutes=300), route("B", 0, 400, 1.9, 900)])
    assert result.winner == 1
    assert result.reason == (
        "B has the fewest Severe miles: 0 against 25 on A. It takes 10 h longer."
    )


def test_high_miles_decide_when_severe_miles_are_equal():
    result = recommend([route("A", 25, 50, 0.1, 300), route("B", 25, 25, 1.5, 900)])
    assert result.winner == 1
    assert "fewest High miles: 25 against 50 on A" in result.reason


def test_average_risk_decides_next():
    result = recommend([route("A", 0, 0, 0.4, 300), route("B", 0, 0, 0.2, 900)])
    assert result.winner == 1
    assert "lowest average risk: 0.20 against 0.40 on A" in result.reason


def test_a_safer_route_that_costs_no_time_says_so():
    result = recommend([route("A", 0, 0, 0.0, 300), route("B", 0, 0, 0.09, 370)])
    assert result.reason.endswith("0.00 against 0.09 on B. No other route is faster.")


def test_travel_time_decides_last():
    result = recommend([route("A", minutes=700), route("B", minutes=610), route("C", minutes=640)])
    assert result.winner == 1
    assert result.ranking == [1, 2, 0]
    assert result.reason == "Weather risk is equal, and B is 30 min faster than C."


def test_a_faster_route_that_lost_is_explained():
    result = recommend(
        [route("A", high=10.3, minutes=233), route("B", minutes=277), route("C", minutes=286)]
    )
    assert result.reason == (
        "Weather risk is equal, and B is 9 min faster than C. "
        "A would be 44 min faster, but it has 10.3 High miles."
    )


def test_a_full_tie_keeps_the_first_route_and_says_so():
    result = recommend([route("A"), route("B")])
    assert result.winner == 0
    assert "equal on weather risk and travel time" in result.reason


def test_no_travel_loses_to_any_open_route():
    result = recommend([route("A", minutes=300, blocked=0.1), route("B", 500, 200, 2.9, 2000)])
    assert result.winner == 1
    assert result.reason == (
        "B is the only route without a No Travel checkpoint. It takes 28 h 20 min longer."
    )


def test_nothing_is_recommended_when_every_route_is_blocked():
    result = recommend([route("A", blocked=50), route("B", blocked=10), route("C", blocked=30)])
    assert result.winner is None
    assert result.ranking == [1, 2, 0]
    assert result.reason.startswith("Every route has No Travel weather")


def test_a_tiny_no_travel_stretch_still_blocks_after_rounding():
    result = score("A", [(Risk.LOW, 100), (Risk.NO_TRAVEL, 0.01)], 3600)
    assert result.no_travel_miles == 0.0
    assert result.has_no_travel
    assert recommend([result]).winner is None


def test_score_weights_risk_by_miles():
    result = score("A", [(Risk.LOW, 60), (Risk.HIGH, 20), (Risk.SEVERE, 20)], 7230)
    assert (result.severe_miles, result.high_miles) == (20, 20)
    assert result.average_risk == 1.0  # (0*60 + 2*20 + 3*20) / 100
    assert result.travel_minutes == 120


def test_differences_too_small_to_show_do_not_decide():
    shorter = score("A", [(Risk.SEVERE, 10.01), (Risk.LOW, 90)], 7200)
    faster = score("B", [(Risk.SEVERE, 10.02), (Risk.LOW, 90)], 3600)
    assert recommend([shorter, faster]).winner == 1
