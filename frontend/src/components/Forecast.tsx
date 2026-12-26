import { useEffect, useState } from "react";
import type { Condition, Heatmap, Layer, Plan, Rules } from "../api";
import { dayClock, fullTime, pounds } from "../format";
import type { TripMap } from "../map/tripMap";
import { CONDITIONS, RISK_NAMES, RISKS } from "../risk";
import type { Load } from "../usePlanner";
import { Choices } from "./Choices";
import { RiskIcon } from "./RiskIcon";

const LAYERS: [Layer, string][] = [["overall", "Risk"], ...CONDITIONS];
const LAST_HOUR = 48;
const PLAY_MS = 350;

interface Props {
  plan: Plan;
  heatmap: Load<Heatmap>;
  map: TripMap | null;
  onRetry(): void;
}

/**
 * The 48-hour slider, the layer switch and the legend.
 *
 * The hour lives here, not in the page, so moving the slider re-renders this bar alone and
 * tells the map directly.
 */
export function Forecast({ plan, heatmap, map, onRetry }: Props) {
  const [hour, setHour] = useState(0);
  const [layer, setLayer] = useState<Layer>("overall");
  const [playing, setPlaying] = useState(false);
  const times = heatmap.status === "ready" ? heatmap.data.times : null;
  const running = playing && hour < LAST_HOUR;
  const loadLb = plan.trip.load_lb;

  useEffect(() => map?.setHour(hour, running ? PLAY_MS : undefined), [map, hour, running]);
  useEffect(() => map?.setLayer(layer), [map, layer]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setHour((now) => Math.min(now + 1, LAST_HOUR)), PLAY_MS);
    return () => clearInterval(timer);
  }, [running]);

  return (
    <div className="forecast">
      <div className="forecast-top">
        <p className="forecast-time">
          {times ? (
            <>
              <strong>{fullTime(times[hour]!)}</strong>
              <span>{hour ? `Departure + ${hour} h` : "Hour of departure"}</span>
            </>
          ) : (
            <Status heatmap={heatmap} onRetry={onRetry} />
          )}
        </p>
        <fieldset className="layers">
          <legend className="visually-hidden">Heatmap shows</legend>
          <Choices options={LAYERS} value={layer} onChange={setLayer} />
        </fieldset>
      </div>
      <div className="slider">
        <button
          type="button"
          className="icon-button"
          disabled={!times}
          aria-label={running ? "Pause forecast" : "Play forecast"}
          onClick={() => {
            if (hour === LAST_HOUR) setHour(0);
            setPlaying(!running);
          }}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path d={running ? "M7 5h4v14H7zM13 5h4v14h-4z" : "M8 5l11 7-11 7z"} fill="currentColor" />
          </svg>
        </button>
        <div className="track">
          <input
            type="range"
            max={LAST_HOUR}
            value={hour}
            disabled={!times}
            aria-label="Forecast hour"
            aria-valuetext={times ? `${fullTime(times[hour]!)}, ${hour} hours after departure` : undefined}
            onChange={(event) => {
              setPlaying(false);
              setHour(Number(event.target.value));
            }}
          />
          <div className="ticks" aria-hidden="true">
            {[0, 12, 24, 36, 48].map((tick) => (
              <span key={tick}>{times ? dayClock(times[tick]!) : `${tick} h`}</span>
            ))}
          </div>
        </div>
      </div>
      <Legend layer={layer} rules={plan.rules} />
      <p className="hint">
        Shading shows the hour above. Road colour shows the weather when the truck gets there.
        {layer === "wind" && loadLb > 30_000 && ` ${loadNote(loadLb)}`}
      </p>
    </div>
  );
}

function Status({ heatmap, onRetry }: Pick<Props, "heatmap" | "onRetry">) {
  if (heatmap.status === "failed") {
    return (
      <span role="alert">
        {heatmap.error.message}{" "}
        <button type="button" className="link" onClick={onRetry}>
          Load the heatmap
        </button>
      </span>
    );
  }
  const wait = heatmap.status === "loading" ? heatmap.waitSeconds : undefined;
  return (
    <span role="status">
      {wait === undefined
        ? "Loading the 48-hour heatmap"
        : `The free weather service is at its limit for this minute. Heatmap in ${wait} s.`}
    </span>
  );
}

/** Shapes and words with every colour, and the actual limits when one condition is shown. */
function Legend({ layer, rules }: { layer: Layer; rules: Rules }) {
  return (
    <ul className="legend" aria-label={layer === "overall" ? "Risk levels" : `${layer} limits`}>
      {RISKS.map((risk) => (
        <li key={risk}>
          <RiskIcon risk={risk} size={14} />
          <span>
            {RISK_NAMES[risk]}
            {layer !== "overall" && <small>{limits(rules, layer, risk)}</small>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The load rules are part of the shading, so the plain wind limits alone would mislead. */
const loadNote = (loadLb: number) =>
  `With ${pounds(loadLb)}, 45 mph and up is No Travel` +
  (loadLb > 40_000 ? " and 35 mph and up is Severe." : ".");

function limits(rules: Rules, condition: Condition, risk: number): string {
  const { unit, edges } = rules[condition];
  if (risk === 0) return `under ${edges[0]} ${unit}`;
  if (risk === 4) return condition === "wind" ? `${edges[3]} and up` : `over ${edges[3]}`;
  return `from ${edges[risk - 1]}`;
}
