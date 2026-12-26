import type { LonLat, Route } from "../api";

const RADIANS = Math.PI / 180;
const EARTH_RADIUS_MI = 3958.8;

export function milesBetween([lon1, lat1]: LonLat, [lon2, lat2]: LonLat): number {
  const h =
    Math.sin(((lat2 - lat1) * RADIANS) / 2) ** 2 +
    Math.cos(lat1 * RADIANS) *
      Math.cos(lat2 * RADIANS) *
      Math.sin(((lon2 - lon1) * RADIANS) / 2) ** 2;
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.sqrt(h));
}

/** Web Mercator, 0 to 1 across the world, the units MapLibre draws in. */
export function mercator([lon, lat]: LonLat): [number, number] {
  const y = 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * RADIANS) / 2)) / (2 * Math.PI);
  return [lon / 360 + 0.5, y];
}

/** The point a share `t` of the way from one point to the next. */
export const between = (from: LonLat, to: LonLat, t: number): LonLat => [
  from[0] + (to[0] - from[0]) * t,
  from[1] + (to[1] - from[1]) * t,
];

/**
 * Cut a route's line into one piece per checkpoint: the miles that checkpoint stands for.
 * This draws exactly the attribution the server used to add up miles by risk.
 */
export function stretches(route: Pick<Route, "line" | "checkpoints" | "miles">): LonLat[][] {
  const { line, checkpoints } = route;
  const reached = [0];
  for (let i = 1; i < line.length; i++) {
    reached.push(reached[i - 1]! + milesBetween(line[i - 1]!, line[i]!));
  }
  // The simplified line is a touch shorter than the road, so stretch its miles to match.
  const scale = route.miles / reached.at(-1)!;

  const pieces: LonLat[][] = [];
  let piece: LonLat[] = [line[0]!];
  let i = 1;
  for (let c = 0; c < checkpoints.length - 1; c++) {
    const cut = (checkpoints[c]!.mile + checkpoints[c + 1]!.mile) / 2;
    while (i < line.length - 1 && reached[i]! * scale < cut) piece.push(line[i++]!);
    const [from, to] = [reached[i - 1]! * scale, reached[i]! * scale];
    const t = to > from ? Math.min(Math.max((cut - from) / (to - from), 0), 1) : 0;
    const at = between(line[i - 1]!, line[i]!, t);
    piece.push(at);
    pieces.push(piece);
    piece = [at];
  }
  piece.push(...line.slice(i));
  pieces.push(piece);
  return pieces;
}

/**
 * The checkpoint farthest from every other route: the clearest place for a route's label.
 * The first and last tenth are left alone, because the Start and End labels sit there. A trip
 * too short for a checkpoint in between uses the middle of its line.
 */
export function labelSpot(route: Route, others: Route[]): LonLat {
  const theirs = others.flatMap((other) => other.checkpoints.map((c) => c.position));
  let best = route.line[Math.floor(route.line.length / 2)]!;
  let clearance = 0;
  for (const { position, mile } of route.checkpoints) {
    if (mile < route.miles * 0.1 || mile > route.miles * 0.9) continue;
    const nearest = Math.min(...theirs.map((p) => milesBetween(position, p)));
    if (theirs.length && nearest > clearance) [best, clearance] = [position, nearest];
  }
  return best;
}
