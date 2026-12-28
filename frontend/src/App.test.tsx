import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { forgetAnswers } from "./api";
import { closedPlan, openPlan, time } from "./testPlan";

// jsdom has no WebGL, so these tests also prove the page is complete without the map.
const start = time("2026-12-22T07:00");
const calm = [Array.from({ length: 49 }, () => 10)];
const heatmap = {
  times: Array.from({ length: 49 }, (_, hour) => ({ ...start, at: start.at + hour * 3600 })),
  layers: { overall: calm, wind: calm, rain: calm, snow: calm },
};
const road = { miles: 50, line: [[-105, 40], [-107, 40]] };
type Answer = { status: number; body: unknown };
let answers: Record<string, Answer[]>;
let sent: { path: string; query: Record<string, string> }[];

beforeEach(() => {
  sent = [];
  window.history.replaceState(null, "", "/");
  answers = { places: [], road: [], plan: [], heatmap: [] };
  forgetAnswers();
  vi.stubGlobal("fetch", async (url: string) => {
    const [path, query] = url.split("/api/")[1]!.split("?") as [string, string];
    if (path !== "places" && path !== "road") sent.push({ path, query: Object.fromEntries(new URLSearchParams(query)) });
    const queue = answers[path]!;
    const answer = (queue.length > 1 ? queue.shift() : queue[0]) ?? {
      status: 200,
      body: path === "places" ? { places: [] } : path === "road" ? road : heatmap,
    };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function submitTrip() {
  const user = userEvent.setup(
    vi.isFakeTimers() ? { advanceTimers: (ms) => void vi.advanceTimersByTime(ms) } : {},
  );
  render(<App />);
  await user.type(screen.getByRole("combobox", { name: "Origin" }), "Cheyenne");
  await user.type(screen.getByRole("combobox", { name: "Destination" }), "Laramie");
  await user.click(screen.getByRole("radio", { name: "10 mi" }));
  await user.click(screen.getByRole("button", { name: "Compare routes" }));
  return user;
}

test("sends the trip and opens on the recommended route", async () => {
  answers.plan = [{ status: 200, body: openPlan }];
  const user = await submitTrip();

  expect(await screen.findByText("Take Route B, I-80 / US-B")).toBeVisible();
  expect(sent[0]!.query).toEqual({
    from: "Cheyenne",
    to: "Laramie",
    leave: "now",
    load: "42000",
    every: "10",
    driver: "solo",
  });
  const cards = screen.getAllByRole("article");
  expect(cards).toHaveLength(3);
  // Best first, whatever its letter.
  expect(within(cards[0]!).getByText("Recommended")).toBeVisible();
  expect(within(cards[0]!).getByRole("button")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("heading", { name: "Checkpoints on Route B" })).toBeVisible();

  // Every risk is named in words, not only coloured.
  expect(within(cards[2]!).getByText(/50 mi Severe \(wind\)/)).toBeVisible();

  await user.click(within(cards[1]!).getByRole("button"));
  expect(screen.getByRole("heading", { name: "Checkpoints on Route A" })).toBeVisible();
});

test("a trip asked for again is answered without a request", async () => {
  answers.plan = [{ status: 200, body: openPlan }];
  const user = await submitTrip();
  await user.click(await screen.findByRole("button", { name: "Edit trip" }));
  const asked = sent.length;
  await user.click(screen.getByRole("button", { name: "Compare routes" }));
  expect(await screen.findByText(/^Take Route B/)).toBeVisible();
  expect(sent).toHaveLength(asked);
});

test("the trip is worked out while its form is still open", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answers.plan = [{ status: 200, body: openPlan }];
  answers.places = [{ status: 200, body: { places: [{ label: "Cheyenne, Wyoming", lat: 41, lon: -105 }] } }];
  const user = userEvent.setup({ advanceTimers: (ms) => void vi.advanceTimersByTime(ms) });
  render(<App />);
  for (const name of ["Origin", "Destination"]) {
    await user.type(screen.getByRole("combobox", { name }), "Cheyenne");
    await act(() => vi.advanceTimersByTimeAsync(400));
    await user.click(await screen.findByRole("option"));
  }
  expect(sent).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(800));
  expect(sent.map(({ path }) => path)).toEqual(["plan", "heatmap"]);

  await user.click(screen.getByRole("button", { name: "Compare routes" }));
  expect(await screen.findByText(/^Take Route B/)).toBeVisible();
  expect(sent).toHaveLength(2);
});

test("a trip opened for editing can be kept", async () => {
  answers.plan = [{ status: 200, body: openPlan }];
  const user = await submitTrip();
  await user.click(await screen.findByRole("button", { name: "Edit trip" }));
  expect(screen.getByRole("button", { name: "Keep this trip" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(sent.filter(({ path }) => path === "plan")).toHaveLength(1);
});

test("a reload plans the same trip again", async () => {
  answers.plan = [{ status: 200, body: openPlan }];
  await submitTrip();
  await screen.findByText(/^Take Route B/);
  cleanup();
  forgetAnswers(); // a reload empties the page's memory
  sent = [];

  render(<App />);
  expect(await screen.findByText(/^Take Route B/)).toBeVisible();
  expect(sent[0]!.query).toMatchObject({ from: "Cheyenne", to: "Laramie", every: "10" });
});

test("the heatmap is asked for together with the plan", async () => {
  answers.plan = [{ status: 200, body: openPlan }];
  await submitTrip();
  expect(await screen.findByRole("slider", { name: "Forecast hour" })).toBeEnabled();
  expect(sent.map(({ path }) => path)).toEqual(["plan", "heatmap"]);
  // Neither changes the weather around the routes, so every such trip shares one answer.
  expect(sent[1]!.query).toMatchObject({ leave: "now", every: "25", driver: "solo" });
});

test("a heatmap that starts at another hour than the plan is asked for again", async () => {
  answers.plan = [{ status: 200, body: openPlan }];
  const late = heatmap.times.map((hour) => ({ ...hour, at: hour.at + 3600 }));
  answers.heatmap = [
    { status: 200, body: { ...heatmap, times: late } },
    { status: 200, body: heatmap },
  ];
  await submitTrip();
  expect(await screen.findByRole("slider", { name: "Forecast hour" })).toBeEnabled();
  expect(sent.at(-1)).toMatchObject({ path: "heatmap", query: { leave: "2026-12-22T07:30:00.000Z" } });
});

test("while a trip is worked out, its form can be opened again", async () => {
  const never = new Promise(() => {});
  vi.stubGlobal("fetch", async (url: string) =>
    url.includes("/road") ? new Response(JSON.stringify(road)) : never,
  );
  const user = await submitTrip();
  expect(await screen.findByText("About 50 mi by road.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Edit trip" }));
  expect(screen.getByRole("combobox", { name: "Origin" })).toHaveValue("Cheyenne");
});

test("the wind legend skips a level that the load rules raise", async () => {
  const wind = { unit: "mph", edges: [25, 35, 35, 45] };
  answers.plan = [{ status: 200, body: { ...openPlan, rules: { ...openPlan.rules, wind } } }];
  const user = await submitTrip();
  await user.click(await screen.findByRole("radio", { name: "Wind" }));
  const levels = within(screen.getByRole("list", { name: "wind limits" })).getAllByRole("listitem");
  expect(levels.map((level) => level.textContent)).toEqual([
    "Lowunder 25 mph",
    "Moderatefrom 25",
    "Highnot at this load",
    "Severefrom 35",
    "No Travel45 and up",
  ]);
});

test("never recommends a closed route, and offers the next open departure", async () => {
  answers.plan = [
    { status: 200, body: closedPlan },
    { status: 200, body: openPlan },
  ];
  const user = await submitTrip();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("No safe route at this time");
  expect(alert).toHaveTextContent("Do not dispatch");
  expect(screen.queryByText("Recommended")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Check that departure" }));
  expect(await screen.findByText(/^Take Route B/)).toBeVisible();
  expect(sent.findLast(({ path }) => path === "plan")!.query.leave).toBe("2026-12-22T13:30");
});

test("puts a server message on the field it is about", async () => {
  const message = 'No place called "Laramie" in the US, Canada or Mexico.';
  const body = { code: "place_not_found", message, field: "destination", retry_after: null };
  answers.plan = [{ status: 422, body }];
  await submitTrip();
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Destination" })).toBeInvalid();
  expect(screen.getByRole("combobox", { name: "Destination" })).toHaveValue("Laramie");
  expect(screen.getByRole("combobox", { name: "Origin" })).toBeValid();
});

test("waits and tries again when the free weather service is busy", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const body = { code: "busy", message: "At its limit.", field: null, retry_after: 20 };
  answers.plan = [
    { status: 502, body },
    { status: 200, body: openPlan },
  ];
  await submitTrip();
  expect(await screen.findByText(/Trying again in 2\d s/)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(22_000));
  expect(await screen.findByText(/^Take Route B/)).toBeVisible();
});

test("keeps the plan when only the heatmap fails, and can load it again", async () => {
  const failure = { code: "unavailable", message: "Not available.", field: null, retry_after: null };
  answers.plan = [{ status: 200, body: openPlan }];
  answers.heatmap = [
    { status: 502, body: failure }, // asked with the plan
    { status: 502, body: failure }, // asked again once the plan is there
    { status: 200, body: heatmap },
  ];
  const user = await submitTrip();
  expect(await screen.findByText(/^Take Route B/)).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Load the heatmap" }));
  expect(await screen.findByText("Tue, Dec 22, 7:00 AM MST")).toBeVisible();
});
