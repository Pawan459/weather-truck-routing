import { expect, test } from "vitest";
import { amount, clock, dayClock, duration, fullTime, shortPlace } from "./format";
import { time } from "./testPlan";

test("times show the truck's local clock whatever the browser's zone is", () => {
  expect(clock(time("2026-12-22T00:05"))).toBe("12:05 AM");
  expect(dayClock(time("2026-12-22T19:00"))).toBe("Tue 7:00 PM");
  expect(fullTime(time("2026-12-22T19:00", "CST"))).toBe("Tue, Dec 22, 7:00 PM CST");
});

test("durations", () => {
  expect([45, 60, 545].map(duration)).toEqual(["45 min", "1 h", "9 h 5 min"]);
});

test("amounts never round across a risk limit", () => {
  expect(amount("wind", 34.9)).toBe("34.9");
  expect(amount("rain", 0.098)).toBe("0.098");
  expect(amount("snow", 0)).toBe("0");
});

test("short place names", () => {
  expect(shortPlace("Denver, Colorado")).toBe("Denver");
});
