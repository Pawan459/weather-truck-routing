import { expect, test } from "vitest";
import type { Heatmap, LonLat } from "../api";
import { checkpoint, route, time } from "../testPlan";
import { labelSpot, mercator, milesBetween, stretches } from "./geo";
import { stack } from "./heatLayer";

const length = (line: LonLat[]) =>
  line.slice(1).reduce((sum, point, i) => sum + milesBetween(line[i]!, point), 0);

test("a route is cut into the miles each checkpoint covers", () => {
  const line: LonLat[] = Array.from({ length: 41 }, (_, i) => [-105 - i / 20, 40]);
  const miles = length(line);
  const covers = [12.5, 25, 25, miles - 62.5];
  const checkpoints = [0, 25, 50, miles].map((mile, i) => checkpoint(mile, covers[i]!));
  checkpoints[2]!.covers_miles = 12.5 + (miles - 50) / 2;
  checkpoints[3]!.covers_miles = (miles - 50) / 2;

  const pieces = stretches({ line, checkpoints, miles });
  expect(pieces).toHaveLength(4);
  pieces.forEach((piece, i) => {
    expect(length(piece)).toBeCloseTo(checkpoints[i]!.covers_miles, 1);
    if (i) expect(piece[0]).toEqual(pieces[i - 1]!.at(-1));
  });
});

test("web mercator puts the equator and prime meridian in the middle", () => {
  expect(mercator([0, 0])).toEqual([0.5, 0.5]);
  expect(mercator([-180, 85.0511287])[1]).toBeCloseTo(0, 6);
});

test("a route label goes where the routes are farthest apart", () => {
  const a = route("A", 1);
  const b = structuredClone(a);
  b.checkpoints[1]!.position = [-106, 42];
  expect(labelSpot(b, [a])).toEqual([-106, 42]);
});

test("heatmap bytes are laid out hour by hour, row by row", () => {
  const layer = [
    [1, 2],
    [3, 4],
  ];
  const heatmap: Heatmap = {
    times: [time("2026-12-22T07:00"), time("2026-12-22T08:00")],
    south: 40,
    west: -105,
    lat_step: 1,
    lon_step: 1,
    rows: 2,
    cols: 3,
    half_width_miles: 10,
    nodes: [
      [0, 1],
      [1, 2],
    ],
    layers: { overall: layer, wind: layer, rain: layer, snow: layer },
  };
  expect([...stack(heatmap, "overall")]).toEqual([0, 1, 0, 0, 0, 3, 0, 2, 0, 0, 0, 4]);
});
