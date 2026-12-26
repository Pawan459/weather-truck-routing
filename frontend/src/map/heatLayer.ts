/**
 * The weather heatmap, drawn by the graphics card.
 *
 * All 49 hours are uploaded once, as a stack of small images for each layer (one image per
 * hour, one pixel per weather node). Moving the slider changes a single number, `hour`; the
 * card blends the two nearest images and colours the result. Nothing is fetched, parsed or
 * uploaded while dragging, which is why it stays smooth.
 */
import type { CustomLayerInterface, CustomRenderMethodInput } from "maplibre-gl";
import type { Heatmap, Layer, LonLat } from "../api";
import { mercator, milesBetween } from "./geo";

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform vec4 u_bounds; // left, top, right, bottom in Web Mercator
out vec2 v_place;
out vec2 v_mask;
void main() {
  v_mask = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  v_place = mix(u_bounds.xy, u_bounds.zw, v_mask);
  gl_Position = u_matrix * vec4(v_place, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_severity; // one layer per hour
uniform sampler2D u_mask;          // the soft-edged band around the routes
uniform vec4 u_grid;               // west, south, lon step, lat step
uniform vec2 u_size;               // columns, rows
uniform float u_hour;
uniform float u_strength;
uniform vec3 u_colors[5];
in vec2 v_place;
in vec2 v_mask;
out vec4 color;
const float PI = 3.141592653589793;

void main() {
  float mask = texture(u_mask, v_mask).r;
  if (mask < 0.004) discard;

  // Web Mercator back to degrees, then to a position on the weather grid.
  float lon = v_place.x * 360.0 - 180.0;
  float lat = degrees(atan(sinh(PI * (1.0 - 2.0 * v_place.y))));
  vec2 cell = (vec2(lon, lat) - u_grid.xy) / u_grid.zw;
  vec2 at = (cell + 0.5) / u_size;

  float before = floor(u_hour);
  float raw = mix(texture(u_severity, vec3(at, before)).r,
                  texture(u_severity, vec3(at, min(before + 1.0, 48.0))).r,
                  u_hour - before);
  float severity = raw * 255.0 / 50.0; // 0-1 Low, 1-2 Moderate ... 4-5 No Travel

  // Solid risk colours with a thin soft edge exactly on each threshold.
  float edge = max(fwidth(severity), 0.03);
  vec3 tint = u_colors[0];
  for (int band = 1; band < 5; band++) {
    tint = mix(tint, u_colors[band], smoothstep(float(band) - edge, float(band) + edge, severity));
  }
  // Calm areas stay faint. Inside Low, the tint deepens towards Moderate so fronts can be seen coming.
  float alpha = mix(0.12 + 0.3 * severity, 0.62, smoothstep(0.96, 1.04, severity));
  alpha *= mask * u_strength;
  color = vec4(tint * alpha, alpha);
}`;

const LAYERS: Layer[] = ["overall", "wind", "rain", "snow"];
const MASK_PIXELS = 1024;

export class HeatLayer implements CustomLayerInterface {
  readonly id = "heat";
  readonly type = "custom";
  readonly renderingMode = "2d";

  hour = 0;
  layer: Layer = "overall";
  colors: string[] = [];
  /** Night maps need a little more ink. */
  strength = 1;

  private program: WebGLProgram | null = null;
  private vertices: WebGLVertexArrayObject | null = null;
  private severity = new Map<Layer, WebGLTexture>();
  private mask: WebGLTexture | null = null;
  private data: { heatmap: Heatmap; lines: LonLat[][] } | null = null;
  private bounds: [number, number, number, number] = [0, 0, 0, 0];
  private needsUpload = false;

  setData(heatmap: Heatmap | null, lines: LonLat[][]) {
    this.data = heatmap && { heatmap, lines };
    this.needsUpload = true;
  }

  onAdd(_map: unknown, gl: WebGL2RenderingContext) {
    // A theme change adds this layer again without removing it. Everything uploaded still holds.
    if (this.program && gl.isProgram(this.program)) return;
    this.severity.clear();
    this.mask = null;
    this.program = link(gl);
    this.vertices = gl.createVertexArray();
    this.needsUpload = true;
  }

  onRemove(_map: unknown, gl: WebGL2RenderingContext) {
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vertices);
    gl.deleteTexture(this.mask);
    for (const texture of this.severity.values()) gl.deleteTexture(texture);
    this.severity.clear();
    this.program = this.mask = null;
  }

  render(gl: WebGL2RenderingContext, input: CustomRenderMethodInput) {
    if (!this.data || !this.program) return;
    if (this.needsUpload) this.upload(gl);
    const { heatmap } = this.data;
    const uniform = (name: string) => gl.getUniformLocation(this.program!, name);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vertices);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.severity.get(this.layer)!);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.mask);
    gl.uniform1i(uniform("u_severity"), 0);
    gl.uniform1i(uniform("u_mask"), 1);
    gl.uniformMatrix4fv(uniform("u_matrix"), false, input.defaultProjectionData.mainMatrix);
    gl.uniform4f(uniform("u_bounds"), ...this.bounds);
    gl.uniform4f(uniform("u_grid"), heatmap.west, heatmap.south, heatmap.lon_step, heatmap.lat_step);
    gl.uniform2f(uniform("u_size"), heatmap.cols, heatmap.rows);
    gl.uniform1f(uniform("u_hour"), this.hour);
    gl.uniform1f(uniform("u_strength"), this.strength);
    gl.uniform3fv(uniform("u_colors"), this.colors.flatMap(rgb));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  private upload(gl: WebGL2RenderingContext) {
    const { heatmap, lines } = this.data!;
    const { rows, cols, south, west, lat_step, lon_step } = heatmap;
    const [left, bottom] = mercator([west, south]);
    const [right, top] = mercator([west + (cols - 1) * lon_step, south + (rows - 1) * lat_step]);
    this.bounds = [left, top, right, bottom];

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    for (const layer of LAYERS) {
      const texture = this.severity.get(layer) ?? gl.createTexture();
      this.severity.set(layer, texture);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
      const pixels = stack(heatmap, layer);
      const hours = heatmap.times.length;
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, cols, rows, hours, 0, gl.RED, gl.UNSIGNED_BYTE, pixels);
      smooth(gl, gl.TEXTURE_2D_ARRAY);
    }
    this.mask ??= gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.mask);
    const band = drawBand(lines, this.bounds, heatmap.half_width_miles);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, band);
    smooth(gl, gl.TEXTURE_2D);
    this.needsUpload = false;
  }
}

/** Lay the nodes out as hour x row x column bytes. */
export function stack(heatmap: Heatmap, layer: Layer): Uint8Array {
  const { rows, cols, nodes, times, layers } = heatmap;
  const pixels = new Uint8Array(times.length * rows * cols);
  nodes.forEach(([row, col], node) => {
    layers[layer][node]!.forEach((value, hour) => {
      pixels[(hour * rows + row) * cols + col] = value;
    });
  });
  return pixels;
}

/** Draw the routes as wide, soft-edged strokes: white where the heatmap shows, black elsewhere. */
function drawBand(
  lines: LonLat[][],
  [left, top, right, bottom]: [number, number, number, number],
  halfWidthMiles: number,
): HTMLCanvasElement {
  const scale = MASK_PIXELS / Math.max(right - left, bottom - top);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil((right - left) * scale);
  canvas.height = Math.ceil((bottom - top) * scale);
  const context = canvas.getContext("2d")!;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.lineJoin = context.lineCap = "round";

  const start = lines[0]![0]!;
  const milesPerDegree = milesBetween(start, [start[0] + 1, start[1]]);
  const halfWidth = (halfWidthMiles / milesPerDegree / 360) * scale;
  const path = new Path2D();
  for (const line of lines) {
    line.forEach((point, i) => {
      const [x, y] = mercator(point);
      if (i) path.lineTo((x - left) * scale, (y - top) * scale);
      else path.moveTo((x - left) * scale, (y - top) * scale);
    });
  }
  const steps = 12;
  for (let step = 1; step <= steps; step++) {
    const shade = Math.round((255 * step) / steps);
    context.strokeStyle = `rgb(${shade} ${shade} ${shade})`;
    context.lineWidth = 2 * halfWidth * (1 - (0.4 * step) / steps);
    context.stroke(path);
  }
  return canvas;
}

function smooth(gl: WebGL2RenderingContext, target: number) {
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

function link(gl: WebGL2RenderingContext): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Heatmap shader: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}
