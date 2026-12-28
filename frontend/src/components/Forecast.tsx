import { type PointerEvent, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import type { Condition, Heatmap, Layer, Plan, Risk, Route, Rules } from "../api";
import { dayClock, fullTime } from "../format";
import type { TripMap } from "../map/tripMap";
import { CONDITIONS, RISK_NAMES, RISKS } from "../risk";
import type { Load } from "../usePlanner";
import { Choices } from "./Choices";
import { RiskIcon } from "./RiskIcon";

const LAYERS: [Layer, string][] = [["overall", "Risk"], ...CONDITIONS];
const LAST_HOUR = 48;
const PLAY_MS = 350;
const TOUR_STOPS = 6;

const mayMove = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === false;

interface Props {
  plan: Plan;
  route: Route;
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
export function Forecast({ plan, route, heatmap, map, onRetry }: Props) {
  const [hour, setHour] = useState(0);
  const [layer, setLayer] = useState<Layer>("overall");
  const [playing, setPlaying] = useState(false);
  const [touring, setTouring] = useState(mayMove);
  const times = heatmap.status === "ready" ? heatmap.data.times : null;
  const running = playing && hour < LAST_HOUR;

  // The trip on the slider's scale, in hours from its first one.
  const hoursTo = (at: number) => (times ? (at - times[0]!.at) / 3600 : 0);
  const [leaves, arrives] = [hoursTo(plan.trip.departure.at), hoursTo(route.arrival.at)];

  useEffect(
    () => map?.setHour(hour, running || touring ? PLAY_MS : undefined),
    [map, hour, running, touring],
  );
  useEffect(() => map?.setLayer(layer), [map, layer]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setHour((now) => Math.min(now + 1, LAST_HOUR)), PLAY_MS);
    return () => clearInterval(timer);
  }, [running]);

  // Once, when the weather arrives, the truck drives its trip by itself. A touch of the bar ends it.
  const ready = Boolean(map && times);
  const last = Math.min(Math.ceil(arrives), LAST_HOUR);
  useEffect(() => {
    if (!ready || !touring) return;
    const stops = Array.from({ length: TOUR_STOPS }, (_, i) => Math.round((last * (i + 1)) / TOUR_STOPS));
    const timers = stops.map((stop, i) => setTimeout(() => setHour(stop), PLAY_MS * (i + 2)));
    timers.push(
      setTimeout(() => {
        setTouring(false);
        setHour(0);
      }, PLAY_MS * (TOUR_STOPS + 5)),
    );
    return () => timers.forEach(clearTimeout);
  }, [ready, touring, last]);
  const endTour = () => {
    if (!touring) return;
    // At once, so that the press or the key that ended it counts from the hour of departure.
    flushSync(() => {
      setTouring(false);
      setHour(0);
    });
  };
  const moveTo = (to: number) => {
    setPlaying(false);
    setHour(to);
  };

  return (
    <div className="forecast" onPointerDownCapture={endTour} onKeyDownCapture={endTour}>
      <div className="forecast-top">
        <p className="forecast-time">
          {times ? (
            <>
              <strong>{fullTime(times[hour]!)}</strong>
              <span>{hour ? `Hour ${hour} of ${LAST_HOUR}` : "Hour of departure"}</span>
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
          <Hours
            heatmap={heatmap.status === "ready" ? heatmap.data : null}
            layer={layer}
            hour={hour}
            trip={[leaves, arrives]}
            onMove={moveTo}
          />
          <input
            type="range"
            max={LAST_HOUR}
            value={hour}
            disabled={!times}
            aria-label="Forecast hour"
            aria-valuetext={times ? `${fullTime(times[hour]!)}, hour ${hour} of ${LAST_HOUR}` : undefined}
            onChange={(event) => moveTo(Number(event.target.value))}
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
        Bars: how much of the area around the routes is risky, hour by hour. The line under them
        is this trip. Road colour: the weather when the truck gets there.
      </p>
    </div>
  );
}

interface HoursProps {
  heatmap: Heatmap | null;
  layer: Layer;
  hour: number;
  trip: [leaves: number, arrives: number];
  onMove(hour: number): void;
}

/**
 * When the weather is bad: one bar for each hour, as high as the share of the area around the
 * routes that is not Low, in the colours of its levels.
 * It stands on the slider's own scale, and pressing or dragging it moves the slider.
 */
function Hours({ heatmap, layer, hour, trip: [leaves, arrives], onMove }: HoursProps) {
  const bars = useMemo(() => {
    if (!heatmap) return null;
    const spots = heatmap.layers[layer];
    return heatmap.times.flatMap((time, i) => {
      const share = [0, 0, 0, 0, 0];
      for (const hours of spots) share[Math.min(Math.floor(hours[i]! / 50), 4)]! += 1 / spots.length;
      let top = 28;
      // The worst level stands at the bottom, where every hour's bar starts at the same height.
      return ([4, 3, 2, 1] satisfies Risk[]).flatMap((risk) => {
        if (!share[risk]) return [];
        const height = share[risk]! * 28;
        top -= height;
        return (
          <rect
            key={`${time.at}-${risk}`}
            x={i - 0.38}
            y={top}
            width={0.76}
            height={height}
            fill={`var(--risk-${risk})`}
          />
        );
      });
    });
  }, [heatmap, layer]);
  const move = (event: PointerEvent) => {
    if (!heatmap || !(event.buttons & 1)) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const at = Math.round(((event.clientX - left) / width) * 49 - 0.5);
    onMove(Math.min(Math.max(at, 0), LAST_HOUR));
  };
  return (
    <svg
      className="hours"
      viewBox="-0.5 0 49 34"
      preserveAspectRatio="none"
      aria-hidden="true"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        move(event);
      }}
      onPointerMove={move}
    >
      {bars && <rect x={-0.38} y={28} width={48.76} height={0.6} fill="var(--control)" />}
      {bars}
      {bars && (
        <>
          <rect className="hours-trip" x={leaves} y={31} width={Math.min(arrives, 48.5) - leaves} height={3} />
          <rect className="hours-now" x={hour - 0.5} y={0} width={1} height={29} />
        </>
      )}
    </svg>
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
        : `A service this page needs is busy. Heatmap in ${wait} s.`}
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

function limits(rules: Rules, condition: Condition, risk: number): string {
  const { unit, edges } = rules[condition];
  if (risk === 0) return `under ${edges[0]} ${unit}`;
  if (risk === 4) return condition === "wind" ? `${edges[3]} and up` : `over ${edges[3]}`;
  // The load rules raise wind by a level, which leaves one level unused.
  return edges[risk - 1] === edges[risk] ? "not at this load" : `from ${edges[risk - 1]}`;
}
