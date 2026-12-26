/** Everything drawn on the map. React decides what to show; this class talks to MapLibre. */
import type { FeatureCollection } from "geojson";
import {
  type GeoJSONSource,
  type LineLayerSpecification,
  LngLatBounds,
  Map as MapLibre,
  Marker,
  NavigationControl,
  Popup,
  setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { Heatmap, Layer, LonLat, Plan, Route } from "../api";
import { RISK_SHAPES, RISKS, riskColors } from "../risk";
import { labelSpot, stretches } from "./geo";
import { HeatLayer } from "./heatLayer";

setWorkerUrl(workerUrl);

export type Theme = "light" | "dark";
const STYLES: Record<Theme, string> = {
  light: "https://tiles.openfreemap.org/styles/positron",
  dark: "https://tiles.openfreemap.org/styles/dark",
};
const NOTHING = { type: "FeatureCollection", features: [] } as FeatureCollection;
const TOUCH = 7; // pixels around a click that still count, about the size of a checkpoint
const DRAG_MS = 120; // how long the map takes to reach the hour under the slider

export interface MapEvents {
  onSelect(routeId: string, checkpoint?: number): void;
  onPopupClosed(): void;
}

export class TripMap {
  private readonly map: MapLibre;
  private readonly heat = new HeatLayer();
  private readonly popup = new Popup({
    maxWidth: "300px",
    offset: 12,
    focusAfterOpen: false,
    closeOnClick: false,
  });
  private readonly truck: Marker;
  private markers: Marker[] = [];
  private labels = new Map<string, HTMLElement>();
  private plan: Plan | null = null;
  private heatmap: Heatmap | null = null;
  private selectedId: string | null = null;
  private targetHour = 0;
  private arriveAt = 0;
  private lastFrame = 0;
  private frame = 0;
  private closingPopup = false;

  constructor(
    container: HTMLElement,
    private theme: Theme,
    private readonly events: MapEvents,
  ) {
    this.map = new MapLibre({
      container,
      style: STYLES[theme],
      bounds: [-125, 25, -66, 50],
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      maxPitch: 0,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new NavigationControl({ showCompass: false }), "top-right");

    const truck = document.createElement("div");
    truck.className = "truck-marker";
    truck.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 6h12v10H2zM15 9h4l3 4v3h-7zM6.5 15.5a2 2 0 1 0 .1 0zM17.5 15.5a2 2 0 1 0 .1 0z"/></svg>';
    this.truck = new Marker({ element: truck });

    // The dark style names an icon it does not ship. A blank one keeps the console clean.
    this.map.setMissingStyleImageResolver((id) => {
      this.map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    // A theme change loads a whole new style, so our layers are added again each time.
    this.map.on("style.load", () => this.addLayers());
    this.map.on("webglcontextrestored", () => this.loadStyle());
    // One handler decides what a click means: a checkpoint, else a route, else close the popup.
    this.map.on("click", ({ point: { x, y } }) => {
      if (!this.map.getLayer("routes")) return;
      const near = (layer: string) =>
        this.map.queryRenderedFeatures(
          [[x - TOUCH, y - TOUCH], [x + TOUCH, y + TOUCH]],
          { layers: [layer] },
        )[0]?.properties;
      const target = near("checkpoint-dots") ?? near("routes");
      if (target) this.events.onSelect(target.route, target.index);
      else this.popup.remove();
    });
    for (const layer of ["checkpoints", "routes"]) {
      this.map.on("mouseenter", layer, () => this.setCursor("pointer"));
      this.map.on("mouseleave", layer, () => this.setCursor(""));
    }
    this.popup.on("close", () => {
      if (!this.closingPopup) this.events.onPopupClosed();
    });
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.map.remove();
  }

  setTheme(theme: Theme) {
    if (theme === this.theme) return;
    this.theme = theme;
    this.loadStyle();
  }

  showPlan(plan: Plan | null) {
    this.plan = plan;
    this.placeMarkers();
    this.refresh();
    if (!plan) return;
    const bounds = new LngLatBounds();
    for (const route of plan.routes) for (const point of route.line) bounds.extend(point);
    // The forecast bar has just taken some of the map's height. Without this, MapLibre would
    // fit the routes to the old size and cut off the lowest one.
    this.map.resize();
    const { clientWidth: width, clientHeight: height } = this.map.getContainer();
    const side = Math.min(60, width * 0.08);
    const vertical = Math.min(60, height * 0.12);
    this.map.fitBounds(bounds, {
      padding: { left: side, right: side, top: vertical, bottom: vertical },
      duration: prefersStill() ? 0 : 700,
    });
  }

  showHeatmap(heatmap: Heatmap | null) {
    this.heatmap = heatmap;
    this.heat.setData(heatmap, this.plan?.routes.map((route) => route.line) ?? []);
    this.drawHour(this.targetHour);
  }

  selectRoute(id: string | null) {
    if (id === this.selectedId) return;
    this.selectedId = id;
    for (const [route, label] of this.labels) label.ariaPressed = String(route === id);
    this.refresh();
  }

  setLayer(layer: Layer) {
    this.heat.layer = layer;
    this.map.triggerRepaint();
  }

  /** Glide to an hour in `ms`. While dragging, the target moves and the glide follows it. */
  setHour(hour: number, ms = DRAG_MS) {
    this.targetHour = hour;
    if (prefersStill()) return this.drawHour(hour);
    const now = performance.now();
    this.arriveAt = now + ms;
    if (this.frame) return;
    this.lastFrame = now;
    this.frame = requestAnimationFrame(this.glide);
  }

  openPopup(position: LonLat, content: HTMLElement) {
    this.popup.setLngLat(position).setDOMContent(content);
    if (!this.popup.isOpen()) this.popup.addTo(this.map);
    this.map.easeTo({ center: position, duration: prefersStill() ? 0 : 400 });
  }

  closePopup() {
    this.closingPopup = true;
    this.popup.remove();
    this.closingPopup = false;
  }

  /** Each frame covers its share of the time left, so the speed is even on any screen. */
  private readonly glide = (now: number) => {
    const share = Math.max((now - this.lastFrame) / (this.arriveAt - this.lastFrame), 0);
    const arrived = share >= 1;
    const { hour } = this.heat;
    this.lastFrame = now;
    this.drawHour(arrived ? this.targetHour : hour + (this.targetHour - hour) * share);
    this.frame = arrived ? 0 : requestAnimationFrame(this.glide);
  };

  private loadStyle() {
    this.map.setStyle(STYLES[this.theme], { diff: false });
  }

  private drawHour(hour: number) {
    this.heat.hour = hour;
    this.map.triggerRepaint();
    const route = this.selected();
    if (!route || !this.heatmap) {
      this.truck.remove();
      return;
    }
    const track = route.truck_by_hour;
    const before = Math.floor(hour);
    const [a, b] = [track[before]!, track[Math.min(before + 1, track.length - 1)]!];
    const t = hour - before;
    this.truck.setLngLat([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    // `addTo` rebuilds the marker, so it must not run on every frame.
    if (!this.truck.getElement().isConnected) this.truck.addTo(this.map);
  }

  private selected(): Route | undefined {
    return this.plan?.routes.find((route) => route.id === this.selectedId);
  }

  private addLayers() {
    const { map } = this;
    const colors = riskColors();
    const dark = this.theme === "dark";
    this.heat.colors = colors;
    this.heat.strength = dark ? 0.9 : 1;
    for (const risk of RISKS) {
      map.addImage(`risk-${risk}`, drawRisk(risk, colors[risk]!, dark), { pixelRatio: 3 });
    }
    const { layers } = map.getStyle();
    const names = layers.filter((layer) => layer.type === "symbol");
    // Above every road, below the place names. The dark style also has a few names between its
    // roads, so the first name is too low: its roads would cover our routes.
    const labels = layers[layers.findLastIndex((layer) => layer.type !== "symbol") + 1]?.id;
    // The dark style's place names are too faint to read at a glance.
    if (dark) for (const { id } of names) map.setPaintProperty(id, "text-color", "#aab7c2");
    map.addSource("routes", { type: "geojson", data: NOTHING });
    map.addSource("checkpoints", { type: "geojson", data: NOTHING });
    map.addLayer(this.heat, labels);
    const round: LineLayerSpecification["layout"] = {
      "line-cap": "round",
      "line-join": "round",
      "line-sort-key": ["get", "order"],
    };
    map.addLayer(
      {
        id: "route-casing",
        type: "line",
        source: "routes",
        layout: round,
        paint: {
          "line-color": ["case", ["get", "selected"], dark ? "#e7edf2" : "#14202b", dark ? "#10161d" : "#ffffff"],
          "line-width": ["case", ["get", "selected"], 8.5, 5.5],
        },
      },
      labels,
    );
    map.addLayer(
      {
        id: "routes",
        type: "line",
        source: "routes",
        layout: round,
        paint: {
          "line-color": ["match", ["get", "risk"], ...RISKS.flatMap((risk) => [risk, colors[risk]!]), "#888"] as never,
          "line-width": ["case", ["get", "selected"], 5, 3],
        },
      },
      labels,
    );
    // Crowded icons hide each other. A dot keeps every checkpoint in sight until you zoom in.
    map.addLayer(
      {
        id: "checkpoint-dots",
        type: "circle",
        source: "checkpoints",
        paint: { "circle-radius": 1.75, "circle-color": dark ? "#10161d" : "#ffffff" },
      },
      labels,
    );
    map.addLayer({
      id: "checkpoints",
      type: "symbol",
      source: "checkpoints",
      layout: {
        "icon-image": ["concat", "risk-", ["get", "risk"]],
        "icon-size": ["case", ["get", "selected"], 1, 0.62],
        "icon-padding": 0,
        // When space is short, keep the selected route's worst checkpoints.
        "symbol-sort-key": ["-", ["case", ["get", "selected"], 0, 10], ["get", "risk"]],
      },
    });
    this.refresh();
  }

  /** Send the current plan and selection to the map's sources. */
  private refresh() {
    const lines = this.map.getSource<GeoJSONSource>("routes");
    const points = this.map.getSource<GeoJSONSource>("checkpoints");
    if (!lines || !points) return;
    const routes = this.plan?.routes ?? [];
    lines.setData({
      type: "FeatureCollection",
      features: routes.flatMap((route) =>
        stretches(route).map((coordinates, i) => {
          const risk = route.checkpoints[i]!.risk;
          const selected = route.id === this.selectedId;
          return {
            type: "Feature" as const,
            geometry: { type: "LineString" as const, coordinates },
            properties: { route: route.id, risk, selected, order: (selected ? 10 : 0) + risk },
          };
        }),
      ),
    });
    points.setData({
      type: "FeatureCollection",
      features: routes.flatMap((route) =>
        route.checkpoints.map((checkpoint, index) => ({
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: checkpoint.position },
          properties: {
            route: route.id,
            index,
            risk: checkpoint.risk,
            selected: route.id === this.selectedId,
          },
        })),
      ),
    });
    this.drawHour(this.heat.hour);
  }

  private placeMarkers() {
    for (const marker of this.markers) marker.remove();
    this.markers = [];
    this.labels.clear();
    const routes = this.plan?.routes ?? [];
    const first = routes[0];
    if (!first) return;
    const add = (element: HTMLElement, at: LonLat, anchor: "center" | "bottom" = "center") =>
      this.markers.push(new Marker({ element, anchor }).setLngLat(at).addTo(this.map));

    for (const [text, at] of [
      ["Start", first.line[0]!],
      ["End", first.line.at(-1)!],
    ] as const) {
      const pin = document.createElement("div");
      pin.className = "place-marker";
      pin.textContent = text;
      add(pin, at, "bottom");
    }
    for (const route of routes) {
      const label = document.createElement("button");
      label.type = "button";
      label.className = "route-marker";
      label.ariaPressed = String(route.id === this.selectedId);
      label.append(...routeLabel(route));
      label.addEventListener("click", (event) => {
        event.stopPropagation();
        this.events.onSelect(route.id);
      });
      this.labels.set(route.id, label);
      add(label, labelSpot(route, routes.filter((other) => other !== route)));
    }
  }

  private setCursor(cursor: string) {
    this.map.getCanvas().style.cursor = cursor;
  }
}

function routeLabel(route: Route): Node[] {
  const letter = document.createElement("b");
  letter.textContent = route.id;
  const hours = Math.floor(route.travel_minutes / 60);
  const minutes = String(route.travel_minutes % 60).padStart(2, "0");
  const text = document.createElement("span");
  text.textContent = `${hours}:${minutes} h`;
  const template = document.createElement("template");
  const { outline, mark = "" } = RISK_SHAPES[route.worst_risk]!;
  template.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${outline}" fill="var(--risk-${route.worst_risk})"/><path d="${mark}" fill="var(--risk-mark)"/></svg>`;
  return [letter, template.content, text];
}

/** Draw a risk shape for the map at three times its size, so it stays crisp on dense screens. */
function drawRisk(risk: number, color: string, dark: boolean): ImageData {
  const size = 72;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d")!;
  context.scale(3, 3);
  context.translate(2, 2);
  const { outline, mark } = RISK_SHAPES[risk]!;
  const shape = new Path2D(outline);
  context.lineJoin = "round";
  context.lineWidth = 3;
  context.strokeStyle = dark ? "#10161d" : "#ffffff";
  context.stroke(shape);
  context.fillStyle = color;
  context.fill(shape);
  if (mark) {
    context.fillStyle = dark ? "#10161d" : "#ffffff";
    context.fill(new Path2D(mark));
  }
  return context.getImageData(0, 0, size, size);
}

const prefersStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
