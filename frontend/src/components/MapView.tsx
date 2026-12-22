import { type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Heatmap, Plan } from "../api";
import { type MapEvents, type Theme, TripMap } from "../map/tripMap";
import { CheckpointPopup } from "./CheckpointPopup";

interface Props {
  ref: RefObject<TripMap | null>;
  theme: Theme;
  plan: Plan | null;
  heatmap: Heatmap | null;
  routeId: string | null;
  checkpoint: number | null;
  onRoute: MapEvents["onRoute"];
  onCheckpoint: MapEvents["onCheckpoint"];
  onPopupClosed: MapEvents["onPopupClosed"];
}

/** Keeps the MapLibre map in step with React state. The map itself never re-renders. */
export default function MapView({ ref, theme, plan, heatmap, routeId, checkpoint, ...events }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [popup] = useState(() => document.createElement("div"));
  const [supported] = useState(hasWebGL2);
  const latest = useRef({ theme, events });
  useEffect(() => {
    latest.current = { theme, events };
  });

  // The map is created once. It calls back through `latest`, so it never holds an old handler.
  useEffect(() => {
    if (!supported) return;
    const map = new TripMap(container.current!, latest.current.theme, {
      onRoute: (id) => latest.current.events.onRoute(id),
      onCheckpoint: (id, index) => latest.current.events.onCheckpoint(id, index),
      onPopupClosed: () => latest.current.events.onPopupClosed(),
    });
    ref.current = map;
    return () => {
      map.destroy();
      ref.current = null;
    };
  }, [ref, supported]);

  useEffect(() => ref.current?.setTheme(theme), [ref, theme]);
  useEffect(() => ref.current?.showPlan(plan), [ref, plan]);
  useEffect(() => ref.current?.showHeatmap(heatmap), [ref, heatmap]);
  useEffect(() => ref.current?.selectRoute(routeId), [ref, routeId]);

  const route = plan?.routes.find((candidate) => candidate.id === routeId);
  const shown = checkpoint === null ? undefined : route?.checkpoints[checkpoint];
  useEffect(() => {
    if (shown) ref.current?.openPopup(shown.position, popup);
    else ref.current?.closePopup();
  }, [ref, shown, popup]);

  return (
    <div className="map">
      <div ref={container} className="map-canvas" />
      {!supported && (
        <p className="map-message" role="status">
          This browser cannot draw the map. The route cards and checkpoint table still work.
        </p>
      )}
      {shown &&
        createPortal(
          <CheckpointPopup routeId={route!.id} checkpoint={shown} loadLb={plan!.trip.load_lb} />,
          popup,
        )}
    </div>
  );
}

function hasWebGL2(): boolean {
  return document.createElement("canvas").getContext("webgl2") !== null;
}
