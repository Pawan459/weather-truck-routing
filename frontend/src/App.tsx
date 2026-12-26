import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { TripRequest } from "./api";
import { CheckpointTable } from "./components/CheckpointTable";
import { Forecast } from "./components/Forecast";
import { RouteCard } from "./components/RouteCard";
import { ThemeButton } from "./components/ThemeButton";
import { TripForm } from "./components/TripForm";
import { TripSummary } from "./components/TripSummary";
import { Verdict } from "./components/Verdict";
import type { Theme, TripMap } from "./map/tripMap";
import { fromLink, toLink } from "./tripLink";
import { usePlanner } from "./usePlanner";

// The map library is large, so the form is ready to use while it loads.
const MapView = lazy(() =>
  import("./components/MapView").catch(() => ({
    default: () => <p className="map map-message">The map could not load. Reload to try again.</p>,
  })),
);

// "Edit trip" disappears when it is pressed. Without this, the keyboard's place is lost.
const focusWhenShown = (button: HTMLElement | null) => button?.focus();

export function App() {
  const { plan, heatmap, submit, loadHeatmap } = usePlanner();
  // index.html picks the first theme before the page is drawn.
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme as Theme);
  const [chosen, setChosen] = useState<{ routeId: string; checkpoint: number | null } | null>(null);
  const [editing, setEditing] = useState(false);
  const [request, setRequest] = useState(() => fromLink(window.location.search));
  const [map, setMap] = useState<TripMap | null>(null);
  const results = useRef<HTMLHeadingElement>(null);
  const stage = useRef<HTMLElement>(null);

  const data = plan.status === "ready" ? plan.data : null;
  // Open on the best-ranked route: the recommended one, or the least bad if all are closed.
  const selected = data?.routes.find((route) =>
    chosen ? route.id === chosen.routeId : route.rank === 1,
  );
  const checkpoint = chosen?.checkpoint ?? null;

  useEffect(() => {
    if (data) results.current?.focus();
  }, [data]);

  // Opened from a link, or reloaded: plan that trip at once.
  useEffect(() => {
    const linked = fromLink(window.location.search);
    if (linked) void submit(linked);
  }, [submit]);

  // Back and Forward change only the address. A reload then shows the trip it names.
  useEffect(() => {
    const reload = () => window.location.reload();
    window.addEventListener("popstate", reload);
    return () => window.removeEventListener("popstate", reload);
  }, []);

  const planTrip = (trip: TripRequest) => {
    setRequest(trip);
    setChosen(null);
    setEditing(false);
    window.history.pushState(null, "", toLink(trip));
    void submit(trip);
  };
  const select = (routeId: string, index: number | null = null) =>
    setChosen({ routeId, checkpoint: index });

  return (
    <main className="app">
      <div className="answer">
        <header className="masthead">
          <h1>Weather-aware truck routing</h1>
          <ThemeButton theme={theme} onChange={setTheme} />
        </header>

        {data && editing && (
          <button
            type="button"
            className="secondary"
            ref={focusWhenShown}
            onClick={() => {
              setEditing(false);
              results.current?.focus();
            }}
          >
            Keep this trip
          </button>
        )}
        {data && !editing ? (
          <TripSummary trip={data.trip} onEdit={() => setEditing(true)} />
        ) : (
          <TripForm
            busy={plan.status === "loading"}
            error={plan.status === "failed" ? plan.error : null}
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
            <Verdict plan={data} onLater={(departure) => planTrip({ ...request!, departure })} />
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
            route={selected}
            checkpoint={checkpoint}
            onSelect={select}
          />
        </Suspense>
        {data && (
          <Forecast plan={data} heatmap={heatmap} map={map} onRetry={() => loadHeatmap(data)} />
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
            onSelect={(index) => {
              select(selected.id, index);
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
      <div className="progress-bar" />
      {waitSeconds === undefined ? (
        <p>
          Finding three routes, then checking the weather for each checkpoint's arrival time. A
          long trip can take half a minute.
        </p>
      ) : (
        <p>A service this page needs is busy. Trying again in {waitSeconds} s.</p>
      )}
    </div>
  );
}
