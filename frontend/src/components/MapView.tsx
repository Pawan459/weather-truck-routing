import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Heatmap, Place, Plan, Road, Route } from "../api";
import { type Theme, TripMap } from "../map/tripMap";
import { CheckpointPopup } from "./CheckpointPopup";

interface Props {
  map: TripMap | null;
  onMap(map: TripMap | null): void;
  theme: Theme;
  /** What is picked in the form, shown until there is a plan. */
  places: Place[];
  /** The first road found, shown until there is a plan. */
  road: Road | null;
  plan: Plan | null;
  heatmap: Heatmap | null;
  route: Route | undefined;
  checkpoint: number | null;
  onSelect(routeId: string, checkpoint?: number): void;
}

/** Keeps the MapLibre map in step with React state. The map itself never re-renders. */
export default function MapView(props: Props) {
  const { map, onMap, theme, places, road, plan, heatmap, route, checkpoint, onSelect } = props;
  const container = useRef<HTMLDivElement>(null);
  const [popup] = useState(() => document.createElement("div"));
  const [supported] = useState(hasWebGL2);
  const select = useEffectEvent(onSelect);

  // The map is created once. Through `select` it always reaches the latest `onSelect`.
  useEffect(() => {
    if (!supported) return;
    const created = new TripMap(container.current!, (id, index) => select(id, index));
    onMap(created);
    return () => {
      created.destroy();
      onMap(null);
    };
  }, [onMap, supported]);

  useEffect(() => map?.setTheme(theme), [map, theme]);
  useEffect(() => map?.showPlan(plan), [map, plan]);
  useEffect(() => map?.showPlaces(places), [map, places]);
  useEffect(() => map?.showRoad(road), [map, road]);
  useEffect(() => map?.showHeatmap(heatmap), [map, heatmap]);
  useEffect(() => map?.selectRoute(route), [map, route]);

  const shown = checkpoint === null ? undefined : route?.checkpoints[checkpoint];
  useEffect(() => {
    if (!shown) return map?.closePopup();
    map?.openPopup(shown.position, popup);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") map?.closePopup();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [map, shown, popup]);

  if (!supported) {
    return (
      <p className="map map-message" role="status">
        This browser cannot draw the map. The route cards and checkpoint table still work.
      </p>
    );
  }
  return (
    <>
      <div ref={container} className="map" />
      {shown &&
        createPortal(
          <CheckpointPopup routeId={route!.id} checkpoint={shown} loadLb={plan!.trip.load_lb} />,
          popup,
        )}
    </>
  );
}

function hasWebGL2(): boolean {
  return document.createElement("canvas").getContext("webgl2") !== null;
}
