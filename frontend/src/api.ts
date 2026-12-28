/** The JSON the Django API sends, and the three calls the page makes. */
import { toLink } from "./tripLink";

/** 0 Low, 1 Moderate, 2 High, 3 Severe, 4 No Travel. The server decides; the page only shows it. */
export type Risk = 0 | 1 | 2 | 3 | 4;
export type LonLat = [number, number];

/** Wall-clock time where the truck is. Already converted, so the browser's own zone never matters. */
export interface LocalTime {
  at: number;
  local: string;
  zone: string;
}

export interface Place {
  label: string;
  lat?: number;
  lon?: number;
}

export interface TripRequest {
  origin: Place;
  destination: Place;
  /** Local time at the origin, or null to leave now. */
  departure: string | null;
  load_lb: number;
  interval_miles: number;
  solo_driver: boolean;
}

export interface Reading {
  value: number;
  risk: Risk;
}

export interface Checkpoint {
  mile: number;
  covers_miles: number;
  position: LonLat;
  road: string;
  eta: LocalTime;
  risk: Risk;
  raised_by_load: boolean;
  wind: Reading;
  rain: Reading;
  snow: Reading;
  gust_mph: number | null;
}

export interface RestStop {
  minutes: number;
  begins: LocalTime;
}

export interface Route {
  id: string;
  rank: number;
  name: string;
  miles: number;
  driving_minutes: number;
  travel_minutes: number;
  arrival: LocalTime;
  worst_risk: Risk;
  average_risk: number;
  miles_by_risk: [number, number, number, number, number];
  line: LonLat[];
  checkpoints: Checkpoint[];
  stops: RestStop[];
  /** Truck position at each hour of the heatmap. */
  truck_by_hour: LonLat[];
}

export type Condition = "wind" | "rain" | "snow";
export type Rules = Record<Condition, { unit: string; edges: [number, number, number, number] }>;

export interface Plan {
  trip: Omit<TripRequest, "departure"> & { departure: LocalTime };
  rules: Rules;
  routes: Route[];
  recommendation: {
    route_id: string | null;
    reason: string;
    later: { departure: LocalTime; route_id: string } | null;
  };
  notices: string[];
}

/** A first look at the way, known seconds before the plan. */
export interface Road {
  miles: number;
  line: LonLat[];
}

export type Layer = "overall" | Condition;

export interface Heatmap {
  times: LocalTime[];
  south: number;
  west: number;
  lat_step: number;
  lon_step: number;
  rows: number;
  cols: number;
  half_width_miles: number;
  nodes: [row: number, col: number][];
  /** Per node, 49 hourly severities. 50 steps per risk band, so 0-49 is Low. */
  layers: Record<Layer, number[][]>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly field: string | null = null,
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

async function call<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/${path}`, { signal }).catch(() => {
    throw new ApiError("Cannot reach the server. Check your connection and try again.");
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw new ApiError(
      data?.message ?? "The server could not answer. Try again.",
      data?.field ?? null,
      data?.retry_after ?? null,
    );
  }
  return data as T;
}

const KEEP_MS = 5 * 60_000; // as long as the server keeps "leave now"
const KEEP_TRIPS = 20;
const kept = new Map<string, { at: number; answer: Promise<unknown> }>();

/** Ask once. A trip asked again, or still on its way, gets the same answer without a request. */
function askOnce<T>(path: string): Promise<T> {
  const known = kept.get(path);
  if (known && Date.now() - known.at < KEEP_MS) return known.answer as Promise<T>;
  const answer = call<T>(path);
  kept.delete(path);
  kept.set(path, { at: Date.now(), answer });
  if (kept.size > KEEP_TRIPS) kept.delete(kept.keys().next().value!);
  answer.catch(() => kept.delete(path));
  return answer;
}

export const forgetAnswers = () => kept.clear();

export const fetchPlan = (trip: TripRequest) => askOnce<Plan>(`plan${toLink(trip)}`);

/** Only the two places decide this road, so nothing else differs in its address. */
export const fetchRoad = (trip: TripRequest) =>
  askOnce<Road>(`road${toLink({ ...trip, departure: null, load_lb: 0, interval_miles: 25, solo_driver: true })}`);

/** The weather around the routes does not depend on the checkpoints or on the driver's rests. */
export const fetchHeatmap = (trip: TripRequest) =>
  askOnce<Heatmap>(`heatmap${toLink({ ...trip, interval_miles: 25, solo_driver: true })}`);

/**
 * The heatmap that belongs to a plan. It was asked for together with the plan; only when "now"
 * passed a full hour between the two does it start at another hour, and is asked for again.
 */
export async function heatmapFor({ trip: { departure } }: Plan, trip: TripRequest) {
  const early = await fetchHeatmap(trip);
  if (early.times[0]!.at === Math.floor(departure.at / 3600) * 3600) return early;
  return fetchHeatmap({ ...trip, departure: new Date(departure.at * 1000).toISOString() });
}

/** Ask for a trip ahead of time. A failure stays quiet: whoever needs the answer asks again. */
export function prepare(trip: TripRequest) {
  for (const answer of [fetchRoad(trip), fetchPlan(trip), fetchHeatmap(trip)]) answer.catch(() => {});
}

export const searchPlaces = (text: string, signal: AbortSignal) =>
  call<{ places: Required<Place>[] }>(`places?q=${encodeURIComponent(text)}`, signal);
