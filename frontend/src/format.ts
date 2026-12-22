import type { Condition, LocalTime } from "./api";

/** The server sends wall-clock text. Reading it as UTC keeps the browser's own zone out of it. */
const wallClock = (time: LocalTime) => new Date(`${time.local}:00Z`);

const clockFormat = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});
const dayFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const weekdayFormat = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });

/** 7:49 AM */
export const clock = (time: LocalTime) => clockFormat.format(wallClock(time));
/** Tue 7:49 AM */
export const dayClock = (time: LocalTime) =>
  `${weekdayFormat.format(wallClock(time))} ${clock(time)}`;
/** Tue, Dec 22, 7:49 AM MST */
export const fullTime = (time: LocalTime) =>
  `${dayFormat.format(wallClock(time))}, ${clock(time)} ${time.zone}`;

/** 9 h 5 min */
export function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export const miles = (value: number) =>
  `${Math.round(value).toLocaleString("en-US")} mi`;

export const pounds = (value: number) => `${value.toLocaleString("en-US")}\u00a0lb`;

/** Shown as precisely as it is judged, so 0.098 in/hr never reads as "0.10, Low". */
export function amount(condition: Condition, value: number): string {
  if (condition === "wind") return value.toFixed(1);
  return value === 0 ? "0" : value.toFixed(3);
}

/** "Denver, Colorado" becomes "Denver" where space is short. */
export const shortPlace = (label: string) => label.split(",")[0] ?? label;
