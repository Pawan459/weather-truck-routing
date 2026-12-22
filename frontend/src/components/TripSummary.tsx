import type { Plan } from "../api";
import { fullTime, pounds, shortPlace } from "../format";

export function TripSummary({ trip, onEdit }: { trip: Plan["trip"]; onEdit: () => void }) {
  return (
    <div className="trip-summary">
      <div>
        <p className="trip-places">
          {shortPlace(trip.origin.label)} <span aria-label="to">→</span>{" "}
          {shortPlace(trip.destination.label)}
        </p>
        <p>
          Leaves {fullTime(trip.departure)}. {pounds(trip.load_lb)},{" "}
          {trip.solo_driver ? "solo driver" : "team drivers"}.
        </p>
      </div>
      <button type="button" className="secondary" onClick={onEdit}>
        Edit trip
      </button>
    </div>
  );
}
