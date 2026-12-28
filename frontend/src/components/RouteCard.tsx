import type { PointerEvent } from "react";
import type { Checkpoint, Risk, Route } from "../api";
import { dayClock, duration, miles } from "../format";
import { CONDITIONS, RISK_NAMES, RISKS } from "../risk";
import { RiskIcon } from "./RiskIcon";

interface Props {
  route: Route;
  recommended: boolean;
  selected: boolean;
  /** Travel time of the slowest route. Every strip is drawn on that one scale. */
  longest: number;
  onSelect(id: string, checkpoint?: number): void;
  onPeek(checkpoint: Checkpoint | null): void;
}

export function RouteCard({ route, recommended, selected, longest, onSelect, onPeek }: Props) {
  const rest = route.travel_minutes - route.driving_minutes;
  const levels = RISKS.toReversed().filter((risk) => route.miles_by_risk[risk] > 0);
  return (
    <article className="card" data-selected={selected}>
      <h3>
        {/* The button's area covers the whole card; its name stays short for screen readers. */}
        <button type="button" aria-pressed={selected} onClick={() => onSelect(route.id)}>
          <span className="letter">{route.id}</span>
          <span>{route.name}</span>
        </button>
        {recommended && <span className="tag">Recommended</span>}
      </h3>
      <p className="card-figures">
        <strong>{duration(route.travel_minutes)}</strong>
        <span>
          Arrives {dayClock(route.arrival)} {route.arrival.zone}
        </span>
        <span>{miles(route.miles)}</span>
      </p>
      <RiskStrip route={route} longest={longest} onSelect={onSelect} onPeek={onPeek} />
      <ul className="risk-miles" aria-label="Miles at each risk level">
        {levels.map((risk) => (
          <li key={risk}>
            <RiskIcon risk={risk} size={14} />
            {miles(route.miles_by_risk[risk])} {RISK_NAMES[risk]}
            {risk > 0 && ` (${causes(route, risk)})`}
          </li>
        ))}
      </ul>
      {/* These two complete the recommendation's inputs: average risk and what time is made of. */}
      <p className="hint">
        Average risk {route.average_risk.toFixed(2)} of 4.{" "}
        {rest > 0 && `Includes ${duration(rest)} of required rest.`}
      </p>
    </article>
  );
}

/** What puts miles at this level, such as "rain" or "wind, snow". */
const causes = (route: Route, risk: Risk) =>
  CONDITIONS.map(([condition]) => condition)
    .filter((condition) =>
      route.checkpoints.some((mark) => mark.risk === risk && mark[condition].risk === risk),
    )
    .join(", ");

/**
 * The trip from start to end: longer means more hours, taller and warmer means riskier. Moving
 * along it shows the spot on the map, a press opens that checkpoint. The table below offers the
 * same to a keyboard.
 */
function RiskStrip({ route, longest, onSelect, onPeek }: Omit<Props, "recommended" | "selected">) {
  const indexAt = ({ clientX, currentTarget }: PointerEvent | React.MouseEvent) => {
    const { left, width } = currentTarget.getBoundingClientRect();
    const mile = ((clientX - left) / width) * route.miles;
    const next = route.checkpoints.findIndex((mark) => mark.mile >= mile);
    if (next < 1) return next < 0 ? route.checkpoints.length - 1 : 0;
    const [before, after] = [route.checkpoints[next - 1]!, route.checkpoints[next]!];
    return mile - before.mile < after.mile - mile ? next - 1 : next;
  };
  const runs: { risk: Risk; miles: number }[] = [];
  for (const { risk, covers_miles } of route.checkpoints) {
    const last = runs.at(-1);
    if (last?.risk === risk) last.miles += covers_miles;
    else runs.push({ risk, miles: covers_miles });
  }
  return (
    <div
      className="strip"
      aria-hidden="true"
      style={{ width: `${(100 * route.travel_minutes) / longest}%` }}
      onPointerMove={(event) => onPeek(route.checkpoints[indexAt(event)]!)}
      onPointerLeave={() => onPeek(null)}
      onClick={(event) => onSelect(route.id, indexAt(event))}
    >
      {runs.map((run, i) => (
        <span
          key={i}
          style={{
            flexGrow: run.miles,
            height: `${20 + run.risk * 20}%`,
            background: `var(--risk-${run.risk})`,
          }}
        />
      ))}
    </div>
  );
}
