import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Place } from "../api";
import { PlaceInput } from "./PlaceInput";

const places = [
  { label: "Portland, Maine", lat: 43.66, lon: -70.26, timezone: "America/New_York" },
  { label: "Portland, Oregon", lat: 45.52, lon: -122.68, timezone: "America/Los_Angeles" },
];
const search = vi.fn(async (_url: string) => new Response(JSON.stringify({ places })));
const picked = vi.fn();

beforeEach(() => vi.stubGlobal("fetch", search));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function Field() {
  const [place, setPlace] = useState<Place>({ label: "" });
  const change = (next: Place) => {
    setPlace(next);
    picked(next);
  };
  return <PlaceInput label="Origin" placeholder="" value={place} onChange={change} />;
}

test("suggestions can be picked with the keyboard alone", async () => {
  const user = userEvent.setup();
  render(<Field />);
  const input = screen.getByRole("combobox", { name: "Origin" });
  await user.type(input, "portland");
  expect(await screen.findAllByRole("option")).toHaveLength(2);
  expect(input).toHaveAttribute("aria-expanded", "true");

  await user.keyboard("{ArrowDown}{ArrowDown}");
  const second = screen.getByRole("option", { name: "Portland, Oregon" });
  expect(second).toHaveAttribute("aria-selected", "true");
  expect(input).toHaveAttribute("aria-activedescendant", second.id);

  await user.keyboard("{Enter}");
  expect(picked).toHaveBeenLastCalledWith(places[1]);
  expect(input).toHaveValue("Portland, Oregon");
  expect(input).toHaveAttribute("aria-expanded", "false");
});

test("one search is sent after typing stops, and none for a picked place", async () => {
  const user = userEvent.setup();
  render(<Field />);
  await user.type(screen.getByRole("combobox"), "portland");
  await user.click(await screen.findByRole("option", { name: "Portland, Maine" }));
  await new Promise((done) => setTimeout(done, 400));
  expect(search).toHaveBeenCalledTimes(1);
  expect(search.mock.calls[0]![0]).toContain("q=portland");
});

test("escape closes the list and keeps the text", async () => {
  const user = userEvent.setup();
  render(<Field />);
  await user.type(screen.getByRole("combobox"), "portland");
  await screen.findAllByRole("option");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("option")).toBeNull();
  expect(screen.getByRole("combobox")).toHaveValue("portland");
});
