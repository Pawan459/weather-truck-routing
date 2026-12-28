import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  fetchPlan,
  fetchRoad,
  type Heatmap,
  heatmapFor,
  type Place,
  type Plan,
  prepare,
  type Road,
  type TripRequest,
} from "./api";

export type Load<T> =
  | { status: "idle" }
  | { status: "loading"; waitSeconds?: number }
  | { status: "ready"; data: T }
  | { status: "failed"; error: ApiError };

const LONGEST_WAIT = 90;

/**
 * Asks for a plan and its heatmap at once. Each shows as soon as it arrives.
 * `expected` says that a trip follows at once, so the page starts by waiting for it.
 * A new trip cancels whatever is still running for the old one.
 */
export function usePlanner(expected: boolean) {
  const [plan, setPlan] = useState<Load<Plan>>({ status: expected ? "loading" : "idle" });
  const [heatmap, setHeatmap] = useState<Load<Heatmap>>({ status: "idle" });
  const running = useRef(new AbortController());

  const asked = useRef<TripRequest>(null);

  const loadHeatmap = useCallback(async (found: Plan) => {
    const { signal } = running.current;
    await load(() => heatmapFor(found, asked.current!), signal, setHeatmap);
  }, []);

  const submit = useCallback(
    async (trip: TripRequest) => {
      running.current.abort();
      running.current = new AbortController();
      const { signal } = running.current;
      setHeatmap({ status: "idle" });
      asked.current = trip;
      prepare(trip);
      const found = await load(() => fetchPlan(trip), signal, setPlan);
      if (found) await loadHeatmap(found);
    },
    [loadHeatmap],
  );

  useEffect(() => () => running.current.abort(), []);

  return { plan, heatmap, submit, loadHeatmap };
}

/** The road between two places, half a second after they are picked or `asked` for by name. */
export function useRoad(places: Place[], asked: boolean): Road | null {
  const [found, setFound] = useState<{ key: string; road: Road } | null>(null);
  const known = places.length === 2 && (asked || places.every(({ lat }) => lat !== undefined));
  const key = known ? JSON.stringify(places) : "";
  useEffect(() => {
    if (!key) return;
    const [from, to] = JSON.parse(key) as [Place, Place];
    fetchRoad(from, to).then(
      (road) => setFound({ key, road }),
      () => {}, // only a first look: the plan will say what is wrong
    );
  }, [key]);
  return found?.key === key ? found.road : null;
}

/** Run one request, keeping `set` informed. Waits and tries again when a free service is busy. */
async function load<T>(
  request: () => Promise<T>,
  signal: AbortSignal,
  set: (state: Load<T>) => void,
): Promise<T | null> {
  for (let attempt = 1; ; attempt++) {
    set({ status: "loading" });
    try {
      const data = await request();
      if (signal.aborted) return null;
      set({ status: "ready", data });
      return data;
    } catch (error) {
      if (signal.aborted) return null;
      const problem =
        error instanceof ApiError ? error : new ApiError("Something went wrong. Try again.");
      const wait = problem.retryAfter;
      if (wait === null || wait > LONGEST_WAIT || attempt === 3) {
        set({ status: "failed", error: problem });
        return null;
      }
      for (let left = wait + 1; left > 0; left--) {
        set({ status: "loading", waitSeconds: left });
        await new Promise((done) => setTimeout(done, 1000));
        if (signal.aborted) return null;
      }
    }
  }
}
