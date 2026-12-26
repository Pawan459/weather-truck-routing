import type { Risk, Route } from "../api";
import { dayClock, duration, miles } from "../format";
import { CONDITIONS, RISK_NAMES, RISKS } from "../risk";
import { RiskIcon } from "./RiskIcon";

interface Props {
  route: Route;
  recommended: boolean;
  selected: boolean;
  onSelect(id: string): void;
}

export function RouteCard({ route, recommended, selected, onSelect }: Props) {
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
      <RiskStrip route={route} />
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

/** The trip from start to end. Taller and warmer means riskier, so it reads without colour. */
function RiskStrip({ route }: { route: Route }) {
  const runs: { risk: Risk; miles: number }[] = [];
  for (const { risk, covers_miles } of route.checkpoints) {
    const last = runs.at(-1);
    if (last?.risk === risk) last.miles += covers_miles;
    else runs.push({ risk, miles: covers_miles });
  }
  return (
    <div className="strip" aria-hidden="true">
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
