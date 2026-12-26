/** The trip in the page address, so a reload keeps it and a dispatcher can send a link to it. */
import type { Place, TripRequest } from "./api";

export function toLink(trip: TripRequest): string {
  const query = new URLSearchParams({
    from: trip.origin.label,
    ...at("from_at", trip.origin),
    to: trip.destination.label,
    ...at("to_at", trip.destination),
    leave: trip.departure ?? "now",
    load: String(trip.load_lb),
    every: String(trip.interval_miles),
    driver: trip.solo_driver ? "solo" : "team",
  });
  return `?${query}`;
}

/** The trip an address describes, or null. Missing or broken numbers get the form's defaults. */
export function fromLink(search: string): TripRequest | null {
  const query = new URLSearchParams(search);
  const from = query.get("from");
  const to = query.get("to");
  if (!from || !to) return null;
  const leave = query.get("leave");
  const load = query.get("load") ?? "";
  return {
    origin: place(from, query.get("from_at")),
    destination: place(to, query.get("to_at")),
    departure: !leave || leave === "now" ? null : leave,
    load_lb: /^\d+$/.test(load) ? Number(load) : 42000,
    interval_miles: [10, 25, 50].find((miles) => String(miles) === query.get("every")) ?? 25,
    solo_driver: query.get("driver") !== "team",
  };
}

const at = (name: string, { lat, lon }: Place) =>
  lat === undefined || lon === undefined ? {} : { [name]: `${lat},${lon}` };

function place(label: string, position: string | null): Place {
  const [lat, lon] = (position ?? "").split(",").map(Number);
  return lat && lon ? { label, lat, lon } : { label };
}
