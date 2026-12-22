/** The 3-D renderer, wrapping three.js: a scene's grid drawn as a surface,
 * its height and colour the value, on a floor whose edges carry the axes'
 * labels, or its dots as points in a box (a path through them if joined); the camera turned by dragging and moved nearer by the wheel, kept
 * across scenes; the cell under the pointer found by a ray from it. The only
 * file that knows three.js.
 *
 * Labels are plain text laid over the canvas where their points project, so
 * they read as the page's own text and never go through markup. Nothing here
 * builds code from strings: the page's Content-Security-Policy allows none. */

import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, PerspectiveCamera,
  Line, Points, PointsMaterial, Raycaster, Scene as World, Vector2, Vector3, WebGLRenderer,
} from "three";

import { webglDrawn } from "../../canvas";
import { valueText } from "../../format";
import { pathsOf, type Scene, type SceneDots, type SceneGrid } from "../scene";
import type { Camera3D, Drawing3D, PointerAt, Renderer3D } from "./renderer";

/** Where the camera starts. */
const START: Camera3D = { azimuth: 40, elevation: 30, distance: 220 };
const FROM: Record<"above" | "front" | "side", Pick<Camera3D, "azimuth" | "elevation">> = {
  above: { azimuth: 0, elevation: 90 }, front: { azimuth: 0, elevation: 0 }, side: { azimuth: 90, elevation: 0 },
};
/** How tall the heights are drawn at first, against a floor 100 across. */
const HEIGHT = 40;
const NEAREST = 40;
const FURTHEST = 600;
/** The most labels along an edge. */
const LABELS = 6;
const radians = Math.PI / 180;

/** The colour of `value` on `colours`, spread evenly from `low` to `high`. */
function colourOf(value: number, low: number, high: number, colours: Color[]): Color {
  const share = high > low ? Math.min(1, Math.max(0, (value - low) / (high - low))) : 0.5;
  const at = share * (colours.length - 1);
  const below = Math.floor(at);
  const above = Math.min(colours.length - 1, below + 1);
  return colours[below]!.clone().lerp(colours[above]!, at - below);
}

/** Where a grid's cells stand: the floor's size, and each cell's point (null: no value). */
interface Layout {
  width: number;
  depth: number;
  height: number;
  at: (row: number, column: number, value: number) => Vector3;
}

/** The side of the floor of a box of points. */
const BOX = 90;

/** A value on an edge of a box of points (an axis spanning `span`), to a thousandth of the span. */
function shortText(value: number, span: number): string {
  const step = 10 ** (Math.floor(Math.log10(span || 1)) - 2);
  return valueText(Number((Math.round(value / step) * step).toPrecision(3)) + 0);
}

function layoutOf(grid: SceneGrid, height: number): Layout {
  const span = Math.max(grid.rows, grid.columns);
  const width = 100 * grid.columns / span;
  const depth = 100 * grid.rows / span;
  const along = (index: number, count: number, size: number) => count > 1 ? -size / 2 + index / (count - 1) * size : 0;
  const up = (value: number) => grid.high > grid.low ? (value - grid.low) / (grid.high - grid.low) * height : height / 2;
  return { width, depth, height, at: (row, column, value) => new Vector3(along(column, grid.columns, width), up(value), along(row, grid.rows, depth)) };
}

/** The surface: a vertex per cell (the cell's index is its vertex's), two triangles per four cells that all have values. */
function surfaceOf(grid: SceneGrid, layout: Layout): BufferGeometry {
  const colours = grid.colours.map((colour) => new Color(colour));
  const positions = new Float32Array(grid.rows * grid.columns * 3);
  const shades = new Float32Array(grid.rows * grid.columns * 3);
  grid.values.forEach((value, index) => {
    const point = layout.at(Math.floor(index / grid.columns), index % grid.columns, value ?? grid.low);
    positions.set([point.x, point.y, point.z], index * 3);
    const colour = colourOf(value ?? grid.low, grid.low, grid.high, colours);
    shades.set([colour.r, colour.g, colour.b], index * 3);
  });
  const triangles: number[] = [];
  const present = (row: number, column: number) => grid.values[row * grid.columns + column] !== null;
  for (let row = 0; row + 1 < grid.rows; row += 1) {
    for (let column = 0; column + 1 < grid.columns; column += 1) {
      if (!present(row, column) || !present(row, column + 1) || !present(row + 1, column) || !present(row + 1, column + 1)) continue;
      const corner = row * grid.columns + column;
      triangles.push(corner, corner + grid.columns, corner + 1, corner + 1, corner + grid.columns, corner + grid.columns + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("color", new BufferAttribute(shades, 3));
  geometry.setIndex(triangles);
  return geometry;
}

/** Lines between neighbouring cells that both have values, a little above the surface. */
function wireframeOf(grid: SceneGrid, layout: Layout): BufferGeometry {
  const points: number[] = [];
  const point = (row: number, column: number) => {
    const value = grid.values[row * grid.columns + column];
    return value === null || value === undefined ? null : layout.at(row, column, value).add(new Vector3(0, 0.15, 0));
  };
  for (let row = 0; row < grid.rows; row += 1) {
    for (let column = 0; column < grid.columns; column += 1) {
      const here = point(row, column);
      if (!here) continue;
      for (const next of [column + 1 < grid.columns ? point(row, column + 1) : null, row + 1 < grid.rows ? point(row + 1, column) : null]) {
        if (next) points.push(here.x, here.y, here.z, next.x, next.y, next.z);
      }
    }
  }
  return new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(points), 3));
}

/** The floor's outline and a line under every labelled column and row. */
function frameOf(grid: SceneGrid, layout: Layout, columns: number[], rows: number[]): BufferGeometry {
  const { width, depth } = layout;
  const [left, right, back, front] = [-width / 2, width / 2, -depth / 2, depth / 2];
  const lines = [
    [left, 0, back, right, 0, back], [right, 0, back, right, 0, front], [right, 0, front, left, 0, front], [left, 0, front, left, 0, back],
    ...columns.map((column) => { const x = layout.at(0, column, grid.low).x; return [x, 0, back, x, 0, front]; }),
    ...rows.map((row) => { const z = layout.at(row, 0, grid.low).z; return [left, 0, z, right, 0, z]; }),
  ];
  return new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(lines.flat()), 3));
}

/** At most `LABELS` of `count` indices, evenly, the first always among them. */
function labelled(count: number): number[] {
  const step = Math.max(1, Math.ceil(count / LABELS));
  return Array.from({ length: Math.ceil(count / step) }, (_, index) => index * step);
}

function mount(element: HTMLElement): Drawing3D {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  const canvas = renderer.domElement;
  canvas.style.display = "block";
  canvas.style.touchAction = "none";
  const labels = document.createElement("div");
  Object.assign(labels.style, { position: "absolute", inset: "0", pointerEvents: "none", overflow: "hidden", fontSize: "11px" });
  const position = element.style.position;
  element.style.position = position || "relative";
  element.append(canvas, labels);

  const world = new World();
  const eye = new PerspectiveCamera(40, 1, 1, 4000);
  const viewListeners = new Set<(shown: Camera3D, byReader: boolean) => void>();
  const pointerListeners = new Set<(at: PointerAt | null) => void>();
  let camera: Camera3D = { ...START };
  let moved = false;
  let height = HEIGHT;
  let scene: Scene | null = null;
  let surface: Mesh | null = null;
  /** The dots drawn, each knowing its part. */
  let dotted: Points[] = [];
  let grid: SceneGrid | null = null;
  let layout: Layout | null = null;
  let placed: { point: Vector3; span: HTMLSpanElement }[] = [];
  /** The upright edge the heights are read on, and its labels (points from its foot), moved to the floor's corner
   * furthest left on the screen as the camera turns, where the surface does not hide it. */
  let upright: { line: LineSegments; labels: { from: Vector3; span: HTMLSpanElement }[] } | null = null;

  const sized = () => {
    const [width, tall] = [element.clientWidth || 600, element.clientHeight || 400];
    renderer.setSize(width, tall);
    eye.aspect = width / tall;
    eye.updateProjectionMatrix();
  };

  const render = () => {
    const target = new Vector3(0, (layout?.height ?? height) / 2, 0);
    // Straight above or below, the camera is held a hair off the pole, so it knows which way is up.
    const elevation = Math.min(89.5, Math.max(-89.5, camera.elevation)) * radians;
    const azimuth = camera.azimuth * radians;
    eye.position.set(Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth))
      .multiplyScalar(camera.distance).add(target);
    eye.lookAt(target);
    eye.updateMatrixWorld();
    if (upright && layout) {
      const { width: across, depth } = layout;
      const corners = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([x, z]) => new Vector3(x! * across / 2, 0, z! * depth / 2));
      const corner = corners.reduce((best, each) => each.clone().project(eye).x < best.clone().project(eye).x ? each : best);
      upright.line.position.copy(corner);
      const outward = corner.clone().setY(0).normalize().multiplyScalar(9);
      for (const { from, span } of upright.labels) placed.push({ point: corner.clone().add(outward).add(from), span });
    }
    renderer.render(world, eye);
    const [width, tall] = [canvas.clientWidth, canvas.clientHeight];
    for (const { point, span } of placed) {
      const projected = point.clone().project(eye);
      span.style.display = projected.z > 1 ? "none" : "";
      span.style.left = `${(projected.x + 1) / 2 * width}px`;
      span.style.top = `${(1 - projected.y) / 2 * tall}px`;
    }
    if (upright) placed.splice(placed.length - upright.labels.length);
  };

  const build = () => {
    for (const child of [...world.children]) {
      world.remove(child);
      if (child instanceof Mesh || child instanceof Line || child instanceof Points) {
        child.geometry.dispose();
        (child.material as MeshBasicMaterial | LineBasicMaterial | PointsMaterial).dispose();
      }
    }
    labels.replaceChildren();
    placed = [];
    upright = null;
    surface = null;
    grid = scene?.parts.find((part): part is SceneGrid => part.kind === "grid") ?? null;
    dotted = [];
    if (!scene) return;
    const { look, axes } = scene;
    const spanOf = (text: string, name: boolean) => {
      const span = document.createElement("span");
      span.textContent = text;
      Object.assign(span.style, { position: "absolute", transform: "translate(-50%, -50%)", whiteSpace: "nowrap", color: look.text,
        opacity: name ? "1" : "0.85" });
      labels.append(span);
      return span;
    };
    const label = (text: string, point: Vector3, name = false) => { placed.push({ point, span: spanOf(text, name) }); };
    const stand = (values: number[], at: (value: number) => number, name: string, span: number) => {
      const line = new LineSegments(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 0, layout!.height, 0]), 3)),
        new LineBasicMaterial({ color: new Color(look.grid) }));
      world.add(line);
      upright = { line, labels: [
        ...values.map((value) => ({ from: new Vector3(0, at(value), 0), span: spanOf(shortText(value, span), false) })),
        { from: new Vector3(0, layout!.height + 10, 0), span: spanOf(name, true) },
      ] };
    };

    const dots = scene.parts.filter((part): part is SceneDots => part.kind === "dots");
    if (!grid && dots.length) {
      // Points in a box: x across, y deep, z up, each spread over the box from its least to its greatest.
      const all = dots.flatMap((part) => part.points);
      const extent = (coordinate: number): [number, number] => {
        const values = all.map((point) => point[coordinate] ?? 0);
        return [Math.min(...values), Math.max(...values)];
      };
      const [xs, ys, zs] = [extent(0), extent(1), extent(2)];
      const share = ([low, high]: [number, number], value: number) => high > low ? (value - low) / (high - low) : 0.5;
      // The box: as wide and deep as a square surface's floor, as tall as a surface.
      const [side, half, tall] = [BOX, BOX / 2, height];
      layout = { width: side, depth: side, height: tall, at: () => new Vector3() };
      const placedAt = (point: number[]) => new Vector3(share(xs, point[0]!) * side - half, share(zs, point[2] ?? 0) * tall, half - share(ys, point[1]!) * side);
      for (const part of dots) {
        const positions = new Float32Array(part.points.flatMap((point) => placedAt(point).toArray()));
        const colours = new Float32Array(part.points.flatMap((_, index) => new Color(part.colours?.[index] ?? part.colour).toArray()));
        const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3)).setAttribute("color", new BufferAttribute(colours, 3));
        const points = new Points(geometry, new PointsMaterial({ size: 3, vertexColors: true, sizeAttenuation: true }));
        points.userData = { part: part.id };
        world.add(points);
        dotted.push(points);
        if (part.joined) {
          for (const indices of pathsOf(part).filter((each) => each.length > 1)) {
            const along = new Float32Array(indices.flatMap((index) => [...positions.slice(3 * index, 3 * index + 3)]));
            world.add(new Line(new BufferGeometry().setAttribute("position", new BufferAttribute(along, 3)),
              new LineBasicMaterial({ color: new Color(part.colour), transparent: true, opacity: 0.5 })));
          }
        }
      }
      const floor = [[-half, 0, -half, half, 0, -half], [half, 0, -half, half, 0, half], [half, 0, half, -half, 0, half], [-half, 0, half, -half, 0, -half]].flat();
      world.add(new LineSegments(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(floor), 3)),
        new LineBasicMaterial({ color: new Color(look.grid) })));
      for (const value of xs) label(shortText(value, xs[1] - xs[0]), new Vector3(share(xs, value) * side - half, 0, half + 6));
      for (const value of ys) label(shortText(value, ys[1] - ys[0]), new Vector3(half + 6, 0, half - share(ys, value) * side));
      label(axes.x.name, new Vector3(0, 0, half + 14), true);
      label(axes.y.name, new Vector3(half + 16, 0, 0), true);
      stand([zs[0], (zs[0] + zs[1]) / 2, zs[1]], (value) => share(zs, value) * tall, axes.z?.name ?? "z", zs[1] - zs[0]);
      return;
    }
    if (!grid) return;
    layout = layoutOf(grid, height);
    const columns = labelled(grid.columns);
    const rows = labelled(grid.rows);
    surface = new Mesh(surfaceOf(grid, layout), new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }));
    world.add(surface);
    if (grid.gaps || grid.rows === 1 || grid.columns === 1) {
      world.add(new LineSegments(wireframeOf(grid, layout), new LineBasicMaterial({ color: new Color(look.surface), transparent: true, opacity: 0.6 })));
    }
    world.add(new LineSegments(frameOf(grid, layout, columns, rows), new LineBasicMaterial({ color: new Color(look.grid) })));
    const { width, depth } = layout;
    for (const column of columns) label(axes.x.labels?.[column] ?? String(column), layout.at(0, column, grid.low).setZ(depth / 2 + 6).setY(0));
    for (const row of rows) label(axes.y.labels?.[row] ?? String(row), layout.at(row, 0, grid.low).setX(width / 2 + 6).setY(0));
    label(axes.x.name, new Vector3(0, 0, depth / 2 + 16), true);
    label(axes.y.name, new Vector3(width / 2 + 18, 0, 0), true);
    const grown = layout;
    stand([grid.low, (grid.low + grid.high) / 2, grid.high], (value) => grown.at(0, 0, value).y, grid.name, grid.high - grid.low);
  };

  /** The camera put where a command says: drawn, kept, reported as not the reader's. */
  const place = (next: Camera3D, start = false) => {
    camera = next;
    moved = !start;
    render();
    for (const listener of viewListeners) listener(camera, false);
  };
  const byReader = (next: Camera3D) => {
    camera = next;
    moved = true;
    render();
    for (const listener of viewListeners) listener(camera, true);
  };

  // What the reader does: drag turns, the wheel moves nearer or further; the pointer reads the cell under it.
  const ray = new Raycaster();
  let dragging: { x: number; y: number } | null = null;
  const pointed = (at: PointerAt | null) => { for (const listener of pointerListeners) listener(at); };
  const listeners: [string, (event: Event) => void, AddEventListenerOptions?][] = [
    ["pointerdown", (event) => {
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      dragging = { x: pointer.clientX, y: pointer.clientY };
      canvas.setPointerCapture?.(pointer.pointerId);
    }],
    ["pointermove", (event) => {
      const pointer = event as PointerEvent;
      if (dragging) {
        const [dx, dy] = [pointer.clientX - dragging.x, pointer.clientY - dragging.y];
        dragging = { x: pointer.clientX, y: pointer.clientY };
        byReader({ ...camera, azimuth: camera.azimuth - dx * 0.4, elevation: Math.min(90, Math.max(-90, camera.elevation + dy * 0.4)) });
        return;
      }
      const box = canvas.getBoundingClientRect();
      const [left, top] = [pointer.clientX - box.left, pointer.clientY - box.top];
      ray.setFromCamera(new Vector2(left / box.width * 2 - 1, 1 - top / box.height * 2), eye);
      if (dotted.length) {
        ray.params.Points = { threshold: 1.5 };
        const near = ray.intersectObjects(dotted)[0];
        return pointed(near?.index === undefined ? { left, top } : { left, top, part: near.object.userData.part as string, index: near.index });
      }
      if (!surface || !grid) return pointed({ left, top });
      const hit = ray.intersectObject(surface)[0];
      if (!hit?.face) return pointed({ left, top });
      const positions = surface.geometry.getAttribute("position");
      const corners = [hit.face.a, hit.face.b, hit.face.c];
      const nearest = corners.reduce((best, corner) =>
        new Vector3().fromBufferAttribute(positions, corner).distanceTo(hit.point) < new Vector3().fromBufferAttribute(positions, best).distanceTo(hit.point) ? corner : best);
      pointed({ left, top, part: grid.id, index: nearest });
    }],
    ["pointerup", () => { dragging = null; }],
    ["pointercancel", () => { dragging = null; }],
    ["pointerleave", () => { if (!dragging) pointed(null); }],
    ["wheel", (event) => {
      event.preventDefault();
      const distance = camera.distance * Math.exp((event as WheelEvent).deltaY * 0.001);
      byReader({ ...camera, distance: Math.min(FURTHEST, Math.max(NEAREST, distance)) });
    }, { passive: false }],
  ];
  for (const [name, listener, options] of listeners) canvas.addEventListener(name, listener, options);
  sized();

  return {
    draw: (given) => {
      scene = given;
      build();
      render();
    },
    view: {
      zoomBy: (factor) => place({ ...camera, distance: Math.min(FURTHEST, Math.max(NEAREST, camera.distance * factor)) }),
      reset: () => {
        height = HEIGHT;
        build();
        place({ ...START }, true);
      },
      turn: (azimuthBy, elevationBy) => place({ ...camera, azimuth: camera.azimuth + azimuthBy,
        elevation: Math.min(90, Math.max(-90, camera.elevation + elevationBy)) }),
      viewFrom: (side) => place({ ...camera, ...FROM[side] }),
      heightBy: (factor) => {
        height = Math.min(400, Math.max(5, height * factor));
        build();
        render();
      },
    },
    shown: () => moved ? camera : null,
    onViewChange: (listener) => { viewListeners.add(listener); return () => { viewListeners.delete(listener); }; },
    onPointer: (listener) => { pointerListeners.add(listener); return () => { pointerListeners.delete(listener); }; },
    resize: () => {
      sized();
      render();
    },
    dispose: () => {
      for (const [name, listener, options] of listeners) canvas.removeEventListener(name, listener, options);
      scene = null;
      build();
      renderer.dispose();
      renderer.forceContextLoss();
      element.replaceChildren();
      element.style.position = position;
    },
  };
}

export const three3d: Renderer3D = { name: "three", dimensions: 3, available: webglDrawn, mount };
