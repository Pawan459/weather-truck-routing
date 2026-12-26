import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Heatmap, Plan } from "../api";
import { type MapEvents, type Theme, TripMap } from "../map/tripMap";
import { CheckpointPopup } from "./CheckpointPopup";

interface Props {
  map: TripMap | null;
  onMap(map: TripMap | null): void;
  theme: Theme;
  plan: Plan | null;
  heatmap: Heatmap | null;
  routeId: string | null;
  checkpoint: number | null;
  onSelect: MapEvents["onSelect"];
  onPopupClosed: MapEvents["onPopupClosed"];
}

/** Keeps the MapLibre map in step with React state. The map itself never re-renders. */
export default function MapView(props: Props) {
  const { map, onMap, theme, plan, heatmap, routeId, checkpoint, onSelect, onPopupClosed } = props;
  const container = useRef<HTMLDivElement>(null);
  const [popup] = useState(() => document.createElement("div"));
  const [supported] = useState(hasWebGL2);
  const latest = useRef({ theme, onSelect, onPopupClosed });
  useEffect(() => {
    latest.current = { theme, onSelect, onPopupClosed };
  });

  // The map is created once. It calls back through `latest`, so it never holds an old handler.
  useEffect(() => {
    if (!supported) return;
    const created = new TripMap(container.current!, latest.current.theme, {
      onSelect: (id, index) => latest.current.onSelect(id, index),
      onPopupClosed: () => latest.current.onPopupClosed(),
    });
    onMap(created);
    return () => {
      created.destroy();
      onMap(null);
    };
  }, [onMap, supported]);

  useEffect(() => map?.setTheme(theme), [map, theme]);
  useEffect(() => map?.showPlan(plan), [map, plan]);
  useEffect(() => map?.showHeatmap(heatmap), [map, heatmap]);
  useEffect(() => map?.selectRoute(routeId), [map, routeId]);

  const route = plan?.routes.find((candidate) => candidate.id === routeId);
  const shown = checkpoint === null ? undefined : route?.checkpoints[checkpoint];
  useEffect(() => {
    if (shown) map?.openPopup(shown.position, popup);
    else map?.closePopup();
  }, [map, shown, popup]);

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
