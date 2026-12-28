import type { Plan } from "../api";
import { dayClock, duration, fullTime } from "../format";
import { RiskIcon } from "./RiskIcon";

/** The answer first: which route to take and the one reason it won, or a plain "do not go". */
export function Verdict({ plan, onLater }: { plan: Plan; onLater: (departure: string) => void }) {
  const { route_id, reason, later } = plan.recommendation;
  if (route_id !== null) {
    const winner = plan.routes.find((route) => route.id === route_id)!;
    return (
      <div className="verdict" role="status">
        <h3 className="verdict-title">
          Take Route {winner.id}, {winner.name}
        </h3>
        <p className="verdict-arrival">
          Arrives {dayClock(winner.arrival)} {winner.arrival.zone}, after{" "}
          {duration(winner.travel_minutes)}
        </p>
        <p>{reason}</p>
      </div>
    );
  }
  return (
    <div className="verdict blocked" role="alert">
      <h3 className="verdict-title">
        <RiskIcon risk={4} size={22} /> No safe route at this time
      </h3>
      <p>{reason}</p>
      {later ? (
        <>
          <p>
            The first departure with an open route is {fullTime(later.departure)}, on Route{" "}
            {later.route_id}.
          </p>
          <button type="button" className="primary" onClick={() => onLater(later.departure.local)}>
            Check that departure
          </button>
        </>
      ) : (
        <p>Every route stays closed for the next 24 hours. Try a later day.</p>
      )}
    </div>
  );
}
