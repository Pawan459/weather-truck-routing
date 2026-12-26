import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { Plan, TripRequest } from "./api";
import { CheckpointTable } from "./components/CheckpointTable";
import { Forecast } from "./components/Forecast";
import { RouteCard } from "./components/RouteCard";
import { ThemeButton, useTheme } from "./components/ThemeButton";
import { TripForm } from "./components/TripForm";
import { TripSummary } from "./components/TripSummary";
import { Verdict } from "./components/Verdict";
import type { TripMap } from "./map/tripMap";
import { fromLink, toLink } from "./tripLink";
import { usePlanner } from "./usePlanner";

// The map library is large, so the form is ready to use while it loads.
const MapView = lazy(() =>
  import("./components/MapView").catch(() => ({
    default: () => <p className="map map-message">The map could not load. Reload to try again.</p>,
  })),
);

/** What the user is looking at. It belongs to one plan, so a new plan starts fresh. */
interface Selection {
  plan: Plan;
  routeId: string;
  checkpoint: number | null;
}

export function App() {
  const { plan, heatmap, submit, loadHeatmap } = usePlanner();
  const [theme, toggleTheme] = useTheme();
  const [chosen, setChosen] = useState<Selection | null>(null);
  const [editing, setEditing] = useState<Plan | null>(null);
  const [request, setRequest] = useState(() => fromLink(window.location.search));
  const [map, setMap] = useState<TripMap | null>(null);
  const results = useRef<HTMLHeadingElement>(null);
  const stage = useRef<HTMLElement>(null);

  const data = plan.status === "ready" ? plan.data : null;
  // Open on the best-ranked route: the recommended one, or the least bad if all are closed.
  const best = data?.routes.find((route) => route.rank === 1);
  const current = chosen?.plan === data ? chosen : null;
  const selected = data?.routes.find((route) => route.id === current?.routeId) ?? best;
  const checkpoint = current?.checkpoint ?? null;

  useEffect(() => {
    if (data) results.current?.focus();
  }, [data]);

  // Opened from a link, or reloaded: plan that trip at once.
  useEffect(() => {
    const linked = fromLink(window.location.search);
    if (linked) void submit(linked);
  }, [submit]);

  const planTrip = (trip: TripRequest) => {
    setRequest(trip);
    window.history.replaceState(null, "", toLink(trip));
    void submit(trip);
  };
  const select = (routeId: string, index: number | null = null) => {
    if (data) setChosen({ plan: data, routeId, checkpoint: index });
  };

  const failure = plan.status === "failed" ? plan.error : null;
  return (
    <main className="app">
      <div className="answer">
        <header className="masthead">
          <h1>Weather-aware truck routing</h1>
          <ThemeButton theme={theme} onToggle={toggleTheme} />
        </header>

        {data && editing !== data ? (
          <TripSummary trip={data.trip} onEdit={() => setEditing(data)} />
        ) : (
          <TripForm
            busy={plan.status === "loading"}
            error={failure}
            initial={request}
            onSubmit={planTrip}
          />
        )}

        {plan.status === "loading" && <Progress waitSeconds={plan.waitSeconds} />}

        {data && (
          <section aria-labelledby="results-heading">
            <h2 id="results-heading" ref={results} tabIndex={-1} className="visually-hidden">
              {data.routes.length} {data.routes.length === 1 ? "route" : "routes"} from {data.trip.origin.label} to{" "}
              {data.trip.destination.label}
            </h2>
            <Verdict
              plan={data}
              onLater={(departure) => planTrip({ ...request!, departure })}
            />
            <div className="cards">
              {data.routes.map((route) => (
                <RouteCard
                  key={route.id}
                  route={route}
                  recommended={route.id === data.recommendation.route_id}
                  selected={route === selected}
                  onSelect={select}
                />
              ))}
            </div>
          </section>
        )}
      </div>

      <section className="stage" aria-label="Map and forecast" ref={stage}>
        <Suspense fallback={<p className="map map-message">Loading the map</p>}>
          <MapView
            map={map}
            onMap={setMap}
            theme={theme}
            plan={data}
            heatmap={heatmap.status === "ready" ? heatmap.data : null}
            routeId={selected?.id ?? null}
            checkpoint={checkpoint}
            onSelect={select}
            onPopupClosed={() => selected && select(selected.id)}
          />
        </Suspense>
        {data && (
          <Forecast
            key={JSON.stringify(data.trip)}
            heatmap={heatmap}
            rules={data.rules}
            loadLb={data.trip.load_lb}
            map={map}
            onRetry={loadHeatmap}
          />
        )}
      </section>

      {data && selected && (
        <div className="details">
          {data.notices.map((notice) => (
            <p key={notice} className="notice">
              {notice}
            </p>
          ))}
          <CheckpointTable
            route={selected}
            interval={data.trip.interval_miles}
            activeIndex={checkpoint}
            onSelect={(id, index) => {
              select(id, index);
              // On a phone the map is above the table, so bring it back into view.
              stage.current?.scrollIntoView({ block: "nearest" });
            }}
          />
        </div>
      )}
    </main>
  );
}

function Progress({ waitSeconds }: { waitSeconds?: number }) {
  return (
    <div className="progress" role="status">
      <span className="progress-bar" aria-hidden="true" />
      {waitSeconds === undefined ? (
        <p>Finding three routes, then checking the weather for each checkpoint's arrival time.</p>
      ) : (
        <p>
          The free weather service has reached its limit for this minute. Trying again in{" "}
          {waitSeconds} s.
        </p>
      )}
    </div>
  );
}
