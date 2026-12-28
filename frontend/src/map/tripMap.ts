/** Everything drawn on the map. React decides what to show; this class talks to MapLibre. */
import type { Feature, Point } from "geojson";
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
import type { Checkpoint, Heatmap, Layer, LonLat, Place, Plan, Road, Route } from "../api";
import { RISK_SHAPES, RISKS } from "../risk";
import { between, labelSpot, stretches } from "./geo";
import { HeatLayer } from "./heatLayer";

setWorkerUrl(workerUrl);

export type Theme = "light" | "dark";
const STYLES: Record<Theme, string> = {
  light: "https://tiles.openfreemap.org/styles/positron",
  dark: "https://tiles.openfreemap.org/styles/dark",
};
const TRUCK =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 6h12v10H2zM15 9h4l3 4v3h-7zM6.5 15.5a2 2 0 1 0 .1 0zM17.5 15.5a2 2 0 1 0 .1 0z"/></svg>';
const TOUCH = 7; // pixels around a click that still count, about the size of a checkpoint
const DRAG_MS = 120; // how long the map takes to reach the hour under the slider

export class TripMap {
  private readonly map: MapLibre;
  private readonly heat = new HeatLayer();
  private readonly popup = new Popup({
    maxWidth: "300px",
    offset: 12,
    focusAfterOpen: false,
    closeOnClick: false,
  });
  private readonly truck = new Marker({ element: element("div", "truck-marker", TRUCK) });
  private readonly spot = new Marker({ element: element("div", "spot-marker", "") });
  private readonly labels = new Map<string, HTMLElement>();
  private markers: Marker[] = [];
  private theme: Theme = "light";
  private plan: Plan | null = null;
  private ends: LonLat[] = [];
  private road: LonLat[] | null = null;
  private inView: LonLat[] = []; // kept in view when the window changes, until the person moves the map
  private selected: Route | undefined;
  private targetHour = 0;
  private arriveAt = 0;
  private lastFrame = 0;
  private frame = 0;

  /** The map stays empty until `setTheme` gives it a style. */
  constructor(
    container: HTMLElement,
    private readonly onSelect: (routeId: string, checkpoint?: number) => void,
  ) {
    this.map = new MapLibre({
      container,
      bounds: [-125, 25, -66, 50],
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      maxPitch: 0,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new NavigationControl({ showCompass: false }), "top-right");

    // The dark style names an icon it does not ship. A blank one keeps the console clean.
    this.map.setMissingStyleImageResolver((id) => {
      this.map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    // A theme change loads a whole new style, so our layers are added again each time.
    this.map.on("style.load", () => this.addLayers());
    // Without its background map, the page still shows the routes and the weather.
    this.map.on("error", () => {
      if (!this.map.getLayer("routes")) {
        this.map.setStyle({ version: 8, sources: {}, layers: [] }, { diff: false });
      }
    });
    this.map.on("resize", () => this.frameView(0));
    this.map.on("movestart", (event) => {
      if (event.originalEvent) this.inView = [];
    });
    this.map.on("webglcontextrestored", () => this.setTheme(this.theme));
    // One handler decides what a click means: a checkpoint, else a route, else close the popup.
    this.map.on("click", ({ point: { x, y } }) => {
      if (!this.map.getLayer("routes")) return;
      const near = (layer: string) =>
        this.map.queryRenderedFeatures(
          [[x - TOUCH, y - TOUCH], [x + TOUCH, y + TOUCH]],
          { layers: [layer] },
        );
      // Where checkpoints crowd, the selected route comes first, then the closest one.
      const distance = ({ geometry, properties }: Feature) => {
        const at = this.map.project((geometry as Point).coordinates as LonLat);
        return Math.hypot(at.x - x, at.y - y) + (properties!.selected ? 0 : 100);
      };
      const [checkpoint] = near("checkpoint-dots").toSorted((a, b) => distance(a) - distance(b));
      const target = (checkpoint ?? near("routes")[0])?.properties;
      if (target) this.onSelect(target.route, target.index);
      else this.popup.remove();
    });
    const { style } = this.map.getCanvas();
    this.map.on("mouseenter", ["checkpoints", "routes"], () => {
      style.cursor = "pointer";
    });
    this.map.on("mouseleave", ["checkpoints", "routes"], () => {
      style.cursor = "";
    });
    // Without its popup, a route is selected but none of its checkpoints.
    this.popup.on("close", () => {
      if (this.selected) this.onSelect(this.selected.id);
    });
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.map.remove();
  }

  setTheme(theme: Theme) {
    this.theme = theme;
    this.map.setStyle(STYLES[theme], { diff: false });
  }

  showPlan(plan: Plan | null) {
    this.plan = plan;
    this.placeMarkers();
    this.refresh();
    if (plan) this.fit(plan.routes.flatMap((route) => route.line));
  }

  /** Before there is a plan: the places picked so far, and a dashed line between two of them. */
  showPlaces(places: Place[]) {
    this.ends = places.flatMap(({ lat, lon }) =>
      lat === undefined || lon === undefined ? [] : [[lon, lat] satisfies LonLat],
    );
    if (this.plan) return;
    this.placeMarkers();
    this.refresh();
    if (this.ends.length === 1) this.map.easeTo({ center: this.ends[0]!, zoom: 5, duration: 700 });
    if (this.ends.length === 2) this.fit(this.ends);
  }

  /** The first road found takes the place of the dashed line. */
  showRoad(road: Road | null) {
    this.road = road && road.line;
    if (this.plan) return;
    this.refresh();
    if (this.road) this.fit(this.road);
  }

  /** Ring one checkpoint while the pointer is on it in a card or in the table. */
  peek(checkpoint: Checkpoint | null) {
    if (!checkpoint) return void this.spot.remove();
    this.spot.setLngLat(checkpoint.position);
    if (!this.spot.getElement().isConnected) this.spot.addTo(this.map);
  }

  private fit(points: LonLat[]) {
    this.inView = points;
    // The forecast bar has just taken some of the map's height. Without this, MapLibre would
    // fit the routes to the old size and cut off the lowest one.
    this.map.resize();
    this.frameView(700);
  }

  private frameView(duration: number) {
    const [first] = this.inView;
    if (!first) return;
    const bounds = new LngLatBounds(first, first);
    for (const point of this.inView) bounds.extend(point);
    const { clientWidth: width, clientHeight: height } = this.map.getContainer();
    const side = Math.min(60, width * 0.08);
    const vertical = Math.min(60, height * 0.12);
    this.map.fitBounds(bounds, {
      padding: { left: side, right: side, top: vertical, bottom: vertical },
      duration,
    });
  }

  showHeatmap(heatmap: Heatmap | null) {
    this.heat.setData(heatmap, this.plan?.routes.map((route) => route.line) ?? []);
    this.drawHour(this.targetHour);
  }

  selectRoute(route: Route | undefined) {
    this.selected = route;
    for (const [id, label] of this.labels) label.ariaPressed = String(id === route?.id);
    this.refresh();
  }

  setLayer(layer: Layer) {
    this.heat.layer = layer;
    this.map.triggerRepaint();
  }

  /** Glide to an hour in `ms`. While dragging, the target moves and the glide follows it. */
  setHour(hour: number, ms = DRAG_MS) {
    this.targetHour = hour;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return this.drawHour(hour);
    const now = performance.now();
    this.arriveAt = now + ms;
    if (this.frame) return;
    this.lastFrame = now;
    this.frame = requestAnimationFrame(this.glide);
  }

  openPopup(position: LonLat, content: HTMLElement) {
    this.popup.setLngLat(position).setDOMContent(content);
    if (!this.popup.isOpen()) this.popup.addTo(this.map);
    if (!this.map.getBounds().contains(position)) {
      this.map.easeTo({ center: position, duration: 400 });
    }
  }

  closePopup() {
    this.popup.remove();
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

  private drawHour(hour: number) {
    this.heat.hour = hour;
    this.map.triggerRepaint();
    if (!this.selected || !this.heat.data) {
      this.truck.remove();
      return;
    }
    const track = this.selected.truck_by_hour;
    const before = Math.floor(hour);
    const from = track[before]!;
    this.truck.setLngLat(between(from, track[before + 1] ?? from, hour - before));
    // `addTo` rebuilds the marker, so it must not run on every frame.
    if (!this.truck.getElement().isConnected) this.truck.addTo(this.map);
  }

  private addLayers() {
    const { map } = this;
    const dark = this.theme === "dark";
    const colors = RISKS.map((risk) => themeColor(`risk-${risk}`));
    const ink = themeColor("ink");
    const outline = themeColor("risk-mark");
    this.heat.colors = colors;
    this.heat.strength = dark ? 0.9 : 1;
    for (const risk of RISKS) {
      map.addImage(`risk-${risk}`, drawRisk(risk, colors[risk]!, outline), { pixelRatio: 3 });
    }
    const { layers } = map.getStyle();
    // Above every road, below the place names. The dark style also has a few names between its
    // roads, so the first name is too low: its roads would cover our routes.
    const labels = layers[layers.findLastIndex((layer) => layer.type !== "symbol") + 1]?.id;
    // The dark style's place names are too faint to read at a glance.
    const names = dark ? layers.filter((layer) => layer.type === "symbol") : [];
    for (const { id } of names) map.setPaintProperty(id, "text-color", "#aab7c2");

    for (const id of ["routes", "checkpoints"]) {
      map.addSource(id, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    }
    map.addLayer(this.heat, labels);
    map.addSource("sketch", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "sketch",
      type: "line",
      source: "sketch",
      layout: { "line-cap": "round" },
      paint: { "line-color": themeColor("accent"), "line-width": 3, "line-dasharray": [0.5, 2] },
    });
    const addLine = (id: string, paint: LineLayerSpecification["paint"]) => {
      const layout = {
        "line-cap": "round",
        "line-join": "round",
        "line-sort-key": ["get", "order"],
      } satisfies LineLayerSpecification["layout"];
      map.addLayer({ id, type: "line", source: "routes", layout, paint }, labels);
    };
    addLine("route-casing", {
      "line-color": ["case", ["get", "selected"], ink, outline],
      "line-width": ["case", ["get", "selected"], 8.5, 5.5],
    });
    addLine("routes", {
      "line-color": ["to-color", ["at", ["get", "risk"], ["literal", colors]]],
      "line-width": ["case", ["get", "selected"], 5, 3],
    });
    // Crowded icons hide each other. A dot keeps every checkpoint in sight until you zoom in.
    map.addLayer(
      {
        id: "checkpoint-dots",
        type: "circle",
        source: "checkpoints",
        paint: { "circle-radius": 1.75, "circle-color": outline },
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
        "symbol-sort-key": ["-", ["get", "order"]],
      },
    });
    this.refresh();
  }

  /** Send the current plan and selection to the map's sources. */
  private refresh() {
    const lines: Feature[] = [];
    const points: Feature[] = [];
    for (const route of this.plan?.routes ?? []) {
      const selected = route.id === this.selected?.id;
      stretches(route).forEach((coordinates, index) => {
        const { risk, position } = route.checkpoints[index]!;
        const properties = { route: route.id, risk, selected, order: (selected ? 10 : 0) + risk };
        lines.push({ type: "Feature", geometry: { type: "LineString", coordinates }, properties });
        points.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: position },
          properties: { ...properties, index },
        });
      });
    }
    const send = (source: string, features: Feature[]) =>
      this.map.getSource<GeoJSONSource>(source)?.setData({ type: "FeatureCollection", features });
    const coordinates = this.road ?? this.ends;
    const geometry = { type: "LineString", coordinates } satisfies Feature["geometry"];
    const sketched = !this.plan && coordinates.length > 1;
    send("sketch", sketched ? [{ type: "Feature", geometry, properties: {} }] : []);
    send("routes", lines);
    send("checkpoints", points);
    this.drawHour(this.heat.hour);
  }

  private placeMarkers() {
    for (const marker of this.markers) marker.remove();
    this.markers = [];
    this.labels.clear();
    const routes = this.plan?.routes ?? [];
    const line = routes[0]?.line ?? this.ends;
    const add = (content: HTMLElement, at: LonLat, anchor: "center" | "bottom") =>
      this.markers.push(new Marker({ element: content, anchor }).setLngLat(at).addTo(this.map));

    if (line.length) add(element("div", "place-marker", "Start"), line[0]!, "bottom");
    if (line.length > 1) add(element("div", "place-marker", "End"), line.at(-1)!, "bottom");
    for (const route of routes) {
      const label = element("button", "route-marker", routeLabel(route));
      label.addEventListener("click", (event) => {
        event.stopPropagation();
        this.onSelect(route.id);
      });
      this.labels.set(route.id, label);
      add(label, labelSpot(route, routes.filter((other) => other !== route)), "center");
    }
  }
}

function element(tag: "div" | "button", className: string, html: string): HTMLElement {
  const made = document.createElement(tag);
  made.className = className;
  made.innerHTML = html;
  return made;
}

/** The route's letter, its worst risk and its travel time, all made by our own server. */
function routeLabel({ id, worst_risk, travel_minutes }: Route): string {
  const { outline, mark = "" } = RISK_SHAPES[worst_risk]!;
  const minutes = String(travel_minutes % 60).padStart(2, "0");
  return `<b>${id}</b>
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="${outline}" fill="var(--risk-${worst_risk})"/>
      <path d="${mark}" fill="var(--risk-mark)"/>
    </svg>
    <span>${Math.floor(travel_minutes / 60)}:${minutes} h</span>`;
}

/** Draw a risk shape for the map at three times its size, so it stays crisp on dense screens. */
function drawRisk(risk: number, color: string, outlineColor: string): ImageData {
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
  context.strokeStyle = outlineColor;
  context.stroke(shape);
  context.fillStyle = color;
  context.fill(shape);
  context.fillStyle = outlineColor;
  context.fill(new Path2D(mark));
  return context.getImageData(0, 0, size, size);
}

/** A colour of the current theme, so the map and the page share the stylesheet's values. */
const themeColor = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
