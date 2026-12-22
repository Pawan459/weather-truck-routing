/** A small, valid plan for the tests. */
import type { Checkpoint, LocalTime, LonLat, Plan, Risk, Route } from "./api";

export const time = (local: string, zone = "MST"): LocalTime => ({
  at: Date.parse(`${local}:00Z`) / 1000,
  local,
  zone,
});

export function checkpoint(mile: number, covers: number, risk: Risk = 0): Checkpoint {
  const calm = { value: 0, risk: 0 as Risk };
  return {
    mile,
    covers_miles: covers,
    position: [-105 - mile / 50, 40],
    road: "I-80",
    eta: time(`2026-12-22T0${Math.floor(mile / 50) + 7}:30`),
    risk,
    raised_by_load: false,
    wind: { value: 5 + risk * 10, risk },
    rain: calm,
    snow: calm,
    gust_mph: 12,
  };
}

export function route(id: string, rank: number, risks: [Risk, Risk, Risk] = [0, 0, 0]): Route {
  const line: LonLat[] = [
    [-105, 40],
    [-106, 40],
    [-107, 40],
  ];
  const miles_by_risk: Route["miles_by_risk"] = [0, 0, 0, 0, 0];
  const covers = [25, 50, 25];
  risks.forEach((risk, i) => (miles_by_risk[risk] += covers[i]!));
  return {
    id,
    rank,
    name: `I-80 / US-${id}`,
    miles: 100,
    driving_minutes: 100 + rank,
    travel_minutes: 100 + rank,
    arrival: time("2026-12-22T09:30"),
    worst_risk: Math.max(...risks) as Risk,
    average_risk: 0,
    miles_by_risk,
    line,
    checkpoints: risks.map((risk, i) => checkpoint(i * 50, covers[i]!, risk)),
    stops: [],
    truck_by_hour: Array.from({ length: 49 }, () => line[0]!),
  };
}

export const openPlan: Plan = {
  trip: {
    origin: { label: "Cheyenne, Wyoming", lat: 41.14, lon: -104.82 },
    destination: { label: "Laramie, Wyoming", lat: 41.31, lon: -105.59 },
    departure: time("2026-12-22T07:30"),
    load_lb: 42000,
    interval_miles: 50,
    solo_driver: true,
  },
  rules: {
    wind: { unit: "mph", edges: [25, 35, 45, 55] },
    rain: { unit: "in/hr", edges: [0.1, 0.25, 0.5, 1] },
    snow: { unit: "in/hr", edges: [0.5, 1, 2, 3] },
  },
  routes: [route("A", 2, [0, 2, 0]), route("B", 1), route("C", 3, [0, 3, 0])],
  recommendation: { route_id: "B", reason: "B has the fewest High miles.", later: null },
  notices: ["One notice."],
};

export const closedPlan: Plan = {
  ...openPlan,
  routes: [route("A", 1, [0, 4, 0]), route("B", 2, [4, 4, 0]), route("C", 3, [4, 4, 4])],
  recommendation: {
    route_id: null,
    reason: "Every route has No Travel weather at this departure time. Do not dispatch.",
    later: { departure: time("2026-12-22T13:30"), route_id: "A" },
  },
};
