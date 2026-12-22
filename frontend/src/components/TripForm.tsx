import { useId, useState } from "react";
import type { ApiError, Place, TripRequest } from "../api";
import { shortPlace } from "../format";
import { PlaceInput } from "./PlaceInput";

const INTERVALS = [10, 25, 50];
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

interface Props {
  busy: boolean;
  error: ApiError | null;
  initial: TripRequest | null;
  onSubmit(trip: TripRequest): void;
}

export function TripForm({ busy, error, initial, onSubmit }: Props) {
  const id = useId();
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
  const problem = (field: string) => (error?.field === field ? error.message : null);
  const knownField = ["origin", "destination", "departure", "load_lb"].includes(error?.field ?? "");

  return (
    <form
      className="trip-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(trip(origin, destination));
      }}
    >
      <PlaceInput
        label="Origin"
        placeholder="City or street address"
        value={origin}
        error={problem("origin")}
        onChange={setOrigin}
      />
      <PlaceInput
        label="Destination"
        placeholder="City or street address"
        value={destination}
        error={problem("destination")}
        onChange={setDestination}
      />

      <fieldset className="field">
        <legend>Departure</legend>
        <Choices
          name={`${id}-when`}
          options={[
            [true, "Now"],
            [false, "Later"],
          ]}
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
          <p className="field-error">{problem("departure")}</p>
        ) : (
          !leaveNow && <p className="hint">Local time at the origin, up to 10 days ahead.</p>
        )}
      </fieldset>

      <div className="field">
        <label htmlFor={`${id}-load`}>Load weight</label>
        <div className="with-unit">
          <input
            id={`${id}-load`}
            type="number"
            inputMode="numeric"
            min={0}
            max={80000}
            step={1}
            required
            value={load}
            aria-invalid={Boolean(problem("load_lb"))}
            aria-describedby={`${id}-load-hint`}
            onChange={(event) => setLoad(event.target.value)}
          />
          <span aria-hidden="true">lb</span>
        </div>
        <p id={`${id}-load-hint`} className={problem("load_lb") ? "field-error" : "hint"}>
          {problem("load_lb") ?? "Wind limits tighten over 30,000 lb and again over 40,000 lb."}
        </p>
      </div>

      <fieldset className="field">
        <legend>Check weather every</legend>
        <Choices
          name={`${id}-interval`}
          options={INTERVALS.map((miles) => [miles, `${miles} mi`])}
          value={interval}
          onChange={setInterval}
        />
      </fieldset>

      <fieldset className="field">
        <legend>Driver</legend>
        <Choices
          name={`${id}-driver`}
          options={[
            [true, "Solo, with rests"],
            [false, "Team, nonstop"],
          ]}
          value={solo}
          onChange={setSolo}
        />
      </fieldset>

      {error && !knownField && (
        <p className="form-error" role="alert">
          {error.message}
        </p>
      )}
      <button type="submit" className="primary" disabled={busy}>
        {busy ? "Comparing routes" : "Compare routes"}
      </button>

      {!initial && (
        <div className="examples">
          <p>Or try one of these trips:</p>
          <ul>
            {EXAMPLES.map(([from, to]) => (
              <li key={from.label}>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setOrigin(from);
                    setDestination(to);
                    onSubmit(trip(from, to));
                  }}
                >
                  {shortPlace(from.label)} to {shortPlace(to.label)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}

/** Radio buttons drawn as one segmented control. */
function Choices<T>(props: {
  name: string;
  options: [T, string][];
  value: T;
  onChange(value: T): void;
}) {
  return (
    <div className="choices">
      {props.options.map(([value, text]) => (
        <label key={text}>
          <input
            type="radio"
            name={props.name}
            checked={value === props.value}
            onChange={() => props.onChange(value)}
          />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}

const pad = (value: number) => String(value).padStart(2, "0");

function tomorrowMorning(): string {
  const day = new Date(Date.now() + 24 * 3600 * 1000);
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}T06:00`;
}
