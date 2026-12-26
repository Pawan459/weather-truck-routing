import { useEffect, useState } from "react";
import type { Condition, Heatmap, Layer, Rules } from "../api";
import { dayClock, fullTime, pounds } from "../format";
import type { TripMap } from "../map/tripMap";
import { RISK_NAMES, RISKS } from "../risk";
import type { Load } from "../usePlanner";
import { RiskIcon } from "./RiskIcon";

const LAYERS: [Layer, string][] = [
  ["overall", "Risk"],
  ["wind", "Wind"],
  ["rain", "Rain"],
  ["snow", "Snow"],
];
const PLAY_MS = 350;

interface Props {
  heatmap: Load<Heatmap>;
  rules: Rules;
  loadLb: number;
  map: TripMap | null;
  onRetry(): void;
}

/**
 * The 48-hour slider, the layer switch and the legend.
 *
 * The hour lives here, not in the page, so moving the slider re-renders this bar alone and
 * tells the map directly.
 */
export function Forecast({ heatmap, rules, loadLb, map, onRetry }: Props) {
  const [hour, setHour] = useState(0);
  const [layer, setLayer] = useState<Layer>("overall");
  const [playing, setPlaying] = useState(false);
  const times = heatmap.status === "ready" ? heatmap.data.times : null;
  const last = (times?.length ?? 49) - 1;

  const running = playing && hour < last;

  useEffect(() => map?.setHour(hour, running ? PLAY_MS : undefined), [map, hour, running]);
  useEffect(() => map?.setLayer(layer), [map, layer]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setHour((now) => Math.min(now + 1, last));
    }, PLAY_MS);
    return () => clearInterval(timer);
  }, [running, last]);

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
        <fieldset className="choices compact">
          <legend className="visually-hidden">Heatmap shows</legend>
          {LAYERS.map(([value, text]) => (
            <label key={value}>
              <input
                type="radio"
                name="layer"
                checked={layer === value}
                onChange={() => setLayer(value)}
              />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <div className="slider">
        <button
          type="button"
          className="icon-button"
          disabled={!times}
          aria-label={running ? "Pause forecast" : "Play forecast"}
          onClick={() => {
            if (hour === last) setHour(0);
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
            min={0}
            max={last}
            step={1}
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
      <Legend layer={layer} rules={rules} />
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
