"""Pick the route: our four preferences, compared strictly in order."""

from collections.abc import Iterable
from dataclasses import dataclass

from planner.domain.risk import Risk


@dataclass(frozen=True)
class RouteScore:
    """What the recommendation looks at, rounded to the precision the user sees.

    Rounding first means a hidden 0.01 mile can never decide between two routes that look
    equal on screen.
    """

    name: str
    severe_miles: float
    high_miles: float
    average_risk: float  # mile-weighted, Low = 0 ... No Travel = 4
    travel_minutes: int
    no_travel_miles: float = 0.0
    has_no_travel: bool = False

    @property
    def order(self) -> tuple:
        return (
            self.has_no_travel,
            self.no_travel_miles,
            self.severe_miles,
            self.high_miles,
            self.average_risk,
            self.travel_minutes,
        )


@dataclass(frozen=True)
class Recommendation:
    winner: int | None  # index into the scores, or None when no route is safe
    ranking: list[int]  # best first
    reason: str


def score(name: str, stretches: Iterable[tuple[Risk, float]], travel_seconds: float) -> RouteScore:
    """Add up a route from (risk, miles) pairs, one per checkpoint."""
    miles = dict.fromkeys(Risk, 0.0)
    for risk, covered in stretches:
        miles[risk] += covered
    total = sum(miles.values())
    return RouteScore(
        name=name,
        severe_miles=round(miles[Risk.SEVERE], 1),
        high_miles=round(miles[Risk.HIGH], 1),
        average_risk=round(sum(risk * m for risk, m in miles.items()) / total, 2),
        travel_minutes=round(travel_seconds / 60),
        no_travel_miles=round(miles[Risk.NO_TRAVEL], 1),
        has_no_travel=miles[Risk.NO_TRAVEL] > 0,
    )


def recommend(scores: list[RouteScore]) -> Recommendation:
    ranking = sorted(range(len(scores)), key=lambda i: scores[i].order)
    best = scores[ranking[0]]
    if best.has_no_travel:
        subject = "The only route has" if len(scores) == 1 else "Every route has"
        reason = f"{subject} No Travel weather at this departure time. Do not dispatch."
        return Recommendation(None, ranking, reason)
    runner_up = scores[ranking[1]] if len(ranking) > 1 else None
    reason = _reason(best, runner_up)
    # A safer route can cost time. Say how much, so the dispatcher can weigh it.
    fastest = min(scores, key=lambda route: route.travel_minutes)
    if fastest.travel_minutes < best.travel_minutes:
        extra = _duration(best.travel_minutes - fastest.travel_minutes)
        if fastest is runner_up:
            reason += f" It takes {extra} longer."
        else:
            reason += f" {fastest.name} would be {extra} faster, but {_drawback(best, fastest)}."
    return Recommendation(ranking[0], ranking, reason)


def _reason(best: RouteScore, other: RouteScore | None) -> str:
    """One sentence naming the first preference that separated the top two."""
    if other is None:
        return f"{best.name} is the only route found, and it is clear of No Travel weather."
    if other.has_no_travel:
        return f"{best.name} is the only route clear of No Travel weather."
    if best.severe_miles != other.severe_miles:
        return (
            f"{best.name} has the fewest Severe miles: "
            f"{best.severe_miles:g} against {other.severe_miles:g} on {other.name}."
        )
    severe = _tied("Severe miles", best.severe_miles)
    if best.high_miles != other.high_miles:
        return (
            f"{severe}, and {best.name} has the fewest High miles: "
            f"{best.high_miles:g} against {other.high_miles:g} on {other.name}."
        )
    high = _tied("Severe or High miles", best.severe_miles + best.high_miles)
    if best.average_risk != other.average_risk:
        return (
            f"{high}, and {best.name} has the lowest average risk: "
            f"{best.average_risk:.2f} against {other.average_risk:.2f} on {other.name}."
        )
    if best.travel_minutes != other.travel_minutes:
        saved = _duration(other.travel_minutes - best.travel_minutes)
        return f"Weather risk is equal, and {best.name} is {saved} faster than {other.name}."
    return f"{best.name} and {other.name} are equal on weather risk and travel time."


def _drawback(best: RouteScore, other: RouteScore) -> str:
    """The first preference on which a route loses to the winner."""
    if other.has_no_travel:
        return "it has No Travel weather"
    if other.severe_miles > best.severe_miles:
        return f"it has {other.severe_miles:g} Severe miles"
    if other.high_miles > best.high_miles:
        return f"it has {other.high_miles:g} High miles"
    return f"its average risk is higher: {other.average_risk:.2f}"


def _tied(what: str, miles: float) -> str:
    return f"The best two routes tie on {what}" if miles else f"The best two routes have no {what}"


def _duration(minutes: int) -> str:
    hours, rest = divmod(minutes, 60)
    return " ".join(
        part for part in (f"{hours} h" * bool(hours), f"{rest} min" * bool(rest)) if part
    )
