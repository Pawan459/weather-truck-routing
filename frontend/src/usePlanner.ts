import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  fetchHeatmap,
  fetchPlan,
  type Heatmap,
  type Plan,
  type TripRequest,
} from "./api";

export type Load<T> =
  | { status: "idle" }
  | { status: "loading"; waitSeconds?: number }
  | { status: "ready"; data: T }
  | { status: "failed"; error: ApiError };

const LONGEST_WAIT = 90;

/**
 * Loads a plan, then its heatmap. The plan shows as soon as it arrives; the heatmap follows.
 * A new trip cancels whatever is still running for the old one.
 */
export function usePlanner() {
  const [plan, setPlan] = useState<Load<Plan>>({ status: "idle" });
  const [heatmap, setHeatmap] = useState<Load<Heatmap>>({ status: "idle" });
  const running = useRef<AbortController | null>(null);
  const lastTrip = useRef<TripRequest | null>(null);

  const loadHeatmap = useCallback(async (trip: TripRequest, signal: AbortSignal) => {
    await load((s) => fetchHeatmap(trip, s), signal, setHeatmap);
  }, []);

  const submit = useCallback(
    async (trip: TripRequest) => {
      running.current?.abort();
      const { signal } = (running.current = new AbortController());
      setHeatmap({ status: "idle" });
      const found = await load((s) => fetchPlan(trip, s), signal, setPlan);
      if (!found) return;
      // Reuse the places and the exact moment the server settled on, so both views agree.
      lastTrip.current = {
        ...trip,
        origin: found.trip.origin,
        destination: found.trip.destination,
        departure: new Date(found.trip.departure.at * 1000).toISOString(),
      };
      await loadHeatmap(lastTrip.current, signal);
    },
    [loadHeatmap],
  );

  const retryHeatmap = useCallback(() => {
    if (lastTrip.current && running.current) {
      void loadHeatmap(lastTrip.current, running.current.signal);
    }
  }, [loadHeatmap]);

  useEffect(() => () => running.current?.abort(), []);

  return { plan, heatmap, submit, retryHeatmap };
}

/** Run one request, keeping `set` informed. Waits and tries again when a free service is busy. */
async function load<T>(
  request: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  set: (state: Load<T>) => void,
): Promise<T | null> {
  set({ status: "loading" });
  for (let attempt = 1; ; attempt++) {
    try {
      const data = await request(signal);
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
      set({ status: "loading" });
    }
  }
}
