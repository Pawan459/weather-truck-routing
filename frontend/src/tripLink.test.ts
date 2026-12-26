import { expect, test } from "vitest";
import type { TripRequest } from "./api";
import { fromLink, toLink } from "./tripLink";

const trip: TripRequest = {
  origin: { label: "Medford, Oregon", lat: 42.3265, lon: -122.8756 },
  destination: { label: "Redding, California" },
  departure: "2026-12-26T06:00",
  load_lb: 25000,
  interval_miles: 10,
  solo_driver: false,
};

test("a link gives back the trip it was made from", () => {
  expect(fromLink(toLink(trip))).toEqual(trip);
  expect(fromLink(toLink({ ...trip, departure: null }))).toEqual({ ...trip, departure: null });
});

test("a link with only two places gets the form's defaults, and one without them is no trip", () => {
  expect(fromLink("?from=Denver&to=Boise")).toEqual({
    origin: { label: "Denver" },
    destination: { label: "Boise" },
    departure: null,
    load_lb: 42000,
    interval_miles: 25,
    solo_driver: true,
  });
  expect(fromLink("?from=Denver&to=Boise&load=abc&every=7")).toMatchObject({
    load_lb: 42000,
    interval_miles: 25,
  });
  expect(fromLink("")).toBeNull();
  expect(fromLink("?from=Denver")).toBeNull();
});
