import { useEffect, useId, useState } from "react";
import { type ApiError, type Place, prepare, type TripRequest } from "../api";
import { shortPlace } from "../format";
import { Choices } from "./Choices";
import { PlaceInput } from "./PlaceInput";

const EXAMPLES: [Place, Place][] = [
  [
    { label: "Denver, Colorado", lat: 39.73924, lon: -104.98486 },
    { label: "Salt Lake City, Utah", lat: 40.75962, lon: -111.88675 },
  ],
  [
    { label: "Seattle, Washington", lat: 47.60383, lon: -122.33006 },
    { label: "Spokane, Washington", lat: 47.65711, lon: -117.42351 },
  ],
  [
    { label: "Calgary, Alberta", lat: 51.0456, lon: -114.0575 },
    { label: "Vancouver, British Columbia", lat: 49.2608, lon: -123.1139 },
  ],
];

const PAUSE_MS = 700; // a pause in typing the load, as every weight asks the routing service again

interface Props {
  error: ApiError | null;
  initial: TripRequest | null;
  /** Called as places are typed and picked, so the map can show them at once. */
  onPlaces(places: Place[]): void;
  onSubmit(trip: TripRequest): void;
}

export function TripForm({ error, initial, onPlaces, onSubmit }: Props) {
  const loadId = useId();
  const [origin, setOrigin] = useState<Place>(initial?.origin ?? { label: "" });
  const [destination, setDestination] = useState<Place>(initial?.destination ?? { label: "" });
  const [leaveNow, setLeaveNow] = useState(!initial?.departure);
  const [departure, setDeparture] = useState(initial?.departure ?? tomorrowMorning());
  const [load, setLoad] = useState(String(initial?.load_lb ?? 42000));
  const [interval, setInterval] = useState(initial?.interval_miles ?? 25);
  const [solo, setSolo] = useState(initial?.solo_driver ?? true);

  const trip = (from: Place, to: Place): TripRequest => ({
    origin: from,
    destination: to,
    departure: leaveNow ? null : departure,
    load_lb: Number(load),
    interval_miles: interval,
    solo_driver: solo,
  });
  // Once both places are picked, the routes are looked up while the rest is filled in.
  const next = trip(origin, destination);
  const complete =
    origin.lat !== undefined && destination.lat !== undefined && load !== "" && next.load_lb <= 80000;
  const nextKey = complete ? JSON.stringify(next) : "";
  useEffect(() => {
    if (!nextKey) return;
    const timer = setTimeout(() => prepare(JSON.parse(nextKey) as TripRequest), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [nextKey]);

  useEffect(() => onPlaces([origin, destination]), [onPlaces, origin, destination]);

  const problem = (field: string) => (error?.field === field ? error.message : null);
  const knownField = ["origin", "destination", "departure", "load_lb"].includes(error?.field ?? "");

  return (
    <form
      className="trip-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(next);
      }}
    >
      {!initial && (
        <div className="examples">
          <p id={`${loadId}-examples`}>See it on a trip that starts now, or enter your own.</p>
          <ul aria-labelledby={`${loadId}-examples`}>
            {EXAMPLES.map(([from, to]) => (
              <li key={from.label}>
                <button
                  type="button"
                  className="example"
                  onPointerEnter={() => onPlaces([from, to])}
                  onPointerLeave={() => onPlaces([origin, destination])}
                  onClick={() => {
                    setOrigin(from);
                    setDestination(to);
                    onSubmit(trip(from, to));
                  }}
                >
                  {shortPlace(from.label)} <span aria-label="to">→</span> {shortPlace(to.label)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <PlaceInput
        label="Origin"
        value={origin}
        error={problem("origin")}
        onChange={setOrigin}
      />
      <PlaceInput
        label="Destination"
        value={destination}
        error={problem("destination")}
        onChange={setDestination}
      />

      <div className="field-pair">
        <fieldset className="field">
          <legend>Departure</legend>
          <Choices
            options={[[true, "Now"], [false, "Later"]]}
            value={leaveNow}
            onChange={setLeaveNow}
          />
          {!leaveNow && (
            <input
              type="datetime-local"
              aria-label="Departure date and time, local to the origin"
              aria-invalid={Boolean(problem("departure"))}
              required
              value={departure}
              onChange={(event) => setDeparture(event.target.value)}
            />
          )}
          {problem("departure") ? (
            <p className="error">{problem("departure")}</p>
          ) : (
            !leaveNow && <p className="hint">Local time at the origin, up to 10 days ahead.</p>
          )}
        </fieldset>

        <div className="field">
          <label htmlFor={loadId}>Load weight</label>
          <div className="with-unit">
            <input
              id={loadId}
              type="number"
              inputMode="numeric"
              min={0}
              max={80000}
              required
              value={load}
              aria-invalid={Boolean(problem("load_lb"))}
              aria-describedby={`${loadId}-hint`}
              onChange={(event) => setLoad(event.target.value)}
            />
            <span aria-hidden="true">lb</span>
          </div>
          <p id={`${loadId}-hint`} className={problem("load_lb") ? "error" : "hint"}>
            {problem("load_lb") ?? "Wind limits tighten over 30,000 lb and again over 40,000 lb."}
          </p>
        </div>
      </div>

      <fieldset className="field">
        <legend>Check weather every</legend>
        <Choices
          options={[[10, "10 mi"], [25, "25 mi"], [50, "50 mi"]]}
          value={interval}
          onChange={setInterval}
        />
      </fieldset>

      <fieldset className="field">
        <legend>Driver</legend>
        <Choices
          options={[[true, "Solo, with rests"], [false, "Team, nonstop"]]}
          value={solo}
          onChange={setSolo}
        />
      </fieldset>

      {error && !knownField && (
        <p className="error" role="alert">
          {error.message}
        </p>
      )}
      <button type="submit" className="primary">
        Compare routes
      </button>
    </form>
  );
}

const pad = (value: number) => String(value).padStart(2, "0");

function tomorrowMorning(): string {
  const day = new Date(Date.now() + 24 * 3600 * 1000);
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}T06:00`;
}
