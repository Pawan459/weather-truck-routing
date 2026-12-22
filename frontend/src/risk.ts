import type { Risk } from "./api";

export const RISKS: Risk[] = [0, 1, 2, 3, 4];
export const RISK_NAMES = ["Low", "Moderate", "High", "Severe", "No Travel"] as const;

/**
 * One road-sign shape per level, so risk never depends on colour: circle, warning diamond,
 * triangle, stop-sign octagon and no-entry bar. Drawn on a 20 x 20 grid, used by both the
 * page (SVG) and the map (canvas).
 */
export const RISK_SHAPES: { outline: string; mark?: string }[] = [
  { outline: "M10 3.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13z" },
  { outline: "M10 1.8L18.2 10L10 18.2L1.8 10z" },
  { outline: "M10 1.6L19 17.6H1z" },
  { outline: "M6.4 1.5h7.2l4.9 4.9v7.2l-4.9 4.9H6.4l-4.9-4.9V6.4z", mark: "M9 5h2v6.2H9zM9 12.8h2v2.2H9z" },
  { outline: "M10 1a9 9 0 1 0 0 18a9 9 0 1 0 0-18z", mark: "M4.6 8.2h10.8v3.6H4.6z" },
];

/** The five risk colours of the current theme, read from the stylesheet. */
export function riskColors(): string[] {
  const styles = getComputedStyle(document.documentElement);
  return RISKS.map((risk) => styles.getPropertyValue(`--risk-${risk}`).trim());
}
