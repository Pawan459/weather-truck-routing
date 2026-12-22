import type { Risk } from "../api";
import { RISK_NAMES, RISK_SHAPES } from "../risk";

/** The road-sign shape for a risk level. Always beside its name, so it is hidden from readers. */
export function RiskIcon({ risk, size = 16 }: { risk: Risk; size?: number }) {
  const { outline, mark } = RISK_SHAPES[risk]!;
  return (
    <svg className="risk-icon" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
      <path d={outline} fill={`var(--risk-${risk})`} />
      {mark && <path d={mark} fill="var(--risk-mark)" />}
    </svg>
  );
}

export function RiskLabel({ risk }: { risk: Risk }) {
  return (
    <span className="risk-label">
      <RiskIcon risk={risk} />
      {RISK_NAMES[risk]}
    </span>
  );
}
