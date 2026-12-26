/** The JSON the Django API sends, and the three calls the page makes. */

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

async function call<T>(path: string, signal: AbortSignal, body?: TripRequest): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    signal,
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  }).catch(() => {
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

export const fetchPlan = (trip: TripRequest, signal: AbortSignal) =>
  call<Plan>("plan", signal, trip);

/** Asks for the places and the exact moment the plan settled on, so both views agree. */
export const fetchHeatmap = ({ departure, ...trip }: Plan["trip"], signal: AbortSignal) =>
  call<Heatmap>("heatmap", signal, {
    ...trip,
    departure: new Date(departure.at * 1000).toISOString(),
  });

export const searchPlaces = (text: string, signal: AbortSignal) =>
  call<{ places: Required<Place>[] }>(`places?q=${encodeURIComponent(text)}`, signal);
