/** What the read-out says where the pointer is: worked out from the scene,
 * so every renderer's figure reads the same. */

import { valueText } from "../format";
import type { Scene, SceneDots, SceneGrid, SceneLine } from "./scene";

export interface ReadOut {
  /** What the pointer is at (`iteration 120`, `row 2, column 3`). */
  heading: string;
  /** A row per value: its colour (none: no key drawn), its value, what it is. */
  rows: { colour: string | null; value: string; name: string }[];
}

/** The point of `points` whose x is nearest `x` (null: none has a value). */
function nearest(points: SceneLine["points"], x: number): [number, number] | null {
  let found: [number, number] | null = null;
  for (const [at, value] of points) {
    if (value === null) continue;
    if (found === null || Math.abs(at - x) < Math.abs(found[0] - x)) found = [at, value];
  }
  return found;
}

function labelled(scene: Scene, axis: "x" | "y", index: number): string {
  return scene.axes[axis].labels?.[index] ?? String(index);
}

/** The read-out of the cell of `grid` in `row` and `column` (null: none there, or no value). */
function cellReadOut(scene: Scene, grid: SceneGrid, row: number, column: number): ReadOut | null {
  if (column < 0 || row < 0 || column >= grid.columns || row >= grid.rows) return null;
  const value = grid.values[row * grid.columns + column];
  if (value === null || value === undefined) return null;
  return {
    heading: `${scene.axes.y.name} ${labelled(scene, "y", row)}, ${scene.axes.x.name} ${labelled(scene, "x", column)}`,
    rows: [{ colour: null, value: valueText(value), name: grid.name }],
  };
}

/** The read-out of dot `at` of `dots`: which recorded point, its coordinates, and its class or number. */
function dotReadOut(scene: Scene, dots: SceneDots, at: number): ReadOut | null {
  const point = dots.points[at];
  if (!point) return null;
  const axes = [scene.axes.x, scene.axes.y, scene.axes.z].slice(0, point.length);
  const coloured = dots.shades ? [{ colour: dots.colours![at]!, value: valueText(dots.shades[at]), name: dots.name }]
    : dots.legend ? [{ colour: dots.colour, value: dots.name, name: "" }] : [];
  return {
    heading: `point ${dots.index[at]}`,
    rows: [...axes.map((axis, coordinate) => ({ colour: null, value: valueText(point[coordinate]), name: axis!.name })), ...coloured],
  };
}

/** The read-out of value `index` of the part `id` (a grid's cells counted row by row; a scatter's dots in
 * the order of its points); null: nothing there. */
export function readOutOfPart(scene: Scene, id: string, index: number): ReadOut | null {
  const part = scene.parts.find((each) => each.id === id);
  if (!Number.isInteger(index)) return null;
  if (part?.kind === "dots") return dotReadOut(scene, part, index);
  if (part?.kind !== "grid") return null;
  return cellReadOut(scene, part, Math.floor(index / part.columns), index % part.columns);
}

/** How near (a share of each axis's span) the pointer must be to a dot to read it. */
const NEAR_A_DOT = 0.02;

/** The dot nearest `x`, `y` among the scene's, measured in shares of each axis's span; null: none near. */
function nearestDot(scene: Scene, x: number, y: number): ReadOut | null {
  const dots = scene.parts.filter((part): part is SceneDots => part.kind === "dots");
  const all = dots.flatMap((part) => part.points);
  if (all.length === 0) return null;
  const span = (coordinate: number) => {
    const values = all.map((point) => point[coordinate]!);
    return Math.max(...values) - Math.min(...values) || 1;
  };
  const [across, up] = [span(0), span(1)];
  let found: { part: SceneDots; at: number; distance: number } | null = null;
  for (const part of dots) {
    part.points.forEach((point, at) => {
      const distance = Math.hypot((point[0]! - x) / across, (point[1]! - y) / up);
      if (distance <= NEAR_A_DOT && (found === null || distance < found.distance)) found = { part, at, distance };
    });
  }
  const nearest = found as { part: SceneDots; at: number } | null;
  return nearest && dotReadOut(scene, nearest.part, nearest.at);
}

/** The read-out at `x`, `y` (values on the scene's axes; a category axis's: an index); null: nothing there. */
export function readOutAt(scene: Scene, x: number, y: number): ReadOut | null {
  if (scene.readOut === "along x") {
    // Where values are not finite: said with the lines' values; a line with no finite value there says none.
    const notFinite = scene.parts.flatMap((part) => part.kind !== "spans" ? []
      : part.spans.filter((span) => x >= span.first && x <= span.last + 1).map((span) => ({ part, span })));
    const without = new Set(notFinite.filter(({ span }) => span.none).map(({ part }) => part.legend));
    const lines = scene.parts.filter((part): part is SceneLine => part.kind === "line" && part.readOut && !without.has(part.legend));
    const found = lines.map((part) => ({ part, point: nearest(part.points, x) })).filter((each) => each.point !== null);
    if (found.length === 0 && notFinite.length === 0) return null;
    const at = found.length === 0 ? null
      : found.reduce((best, each) => (Math.abs(each.point![0] - x) < Math.abs(best - x) ? each.point![0] : best), found[0]!.point![0]);
    const stretch = ({ first, last }: { first: number; last: number }) => first === last ? valueText(first) : `${valueText(first)}–${valueText(last)}`;
    return {
      heading: `${scene.axes.x.name} ${at !== null ? valueText(at) : stretch(notFinite[0]!.span)}`.trim(),
      rows: [
        ...found.map(({ part, point }) => ({ colour: part.colour, value: valueText(point![1]), name: part.name })),
        ...notFinite.map(({ part, span }) => ({ colour: part.colour, value: `${span.count} not finite`,
          name: `${part.name.replace(/ not finite$/, "")}, ${scene.axes.x.name}s ${stretch(span)}` })),
      ],
    };
  }
  if (scene.parts.some((part) => part.kind === "dots")) return nearestDot(scene, x, y);
  for (const part of scene.parts) {
    if (part.kind === "grid") return cellReadOut(scene, part, Math.round(y), Math.round(x));
    if (part.kind === "bars") {
      const bin = part.edges.findIndex((edge, index) => index < part.counts.length && x >= edge && x <= (part.edges[index + 1] as number));
      if (bin < 0) return null;
      return {
        heading: `from ${valueText(part.edges[bin] as number)} to ${valueText(part.edges[bin + 1] as number)}`,
        rows: [{ colour: part.colour, value: String(part.counts[bin]), name: part.name }],
      };
    }
  }
  return null;
}

/** How near (a share of each axis's span) the pointer must be to a line's point to read it alone. */
const NEAR_A_POINT = 0.05;

/** The point of a line read out nearest `x`, `y`, measured in shares of each axis's span: its line (part)
 * and its index; null: none near. */
export function pointNear(scene: Scene, x: number, y: number): { part: string; index: number } | null {
  const lines = scene.parts.filter((part): part is SceneLine => part.kind === "line" && part.readOut);
  const all = lines.flatMap((part) => part.points.filter((point) => point[1] !== null));
  if (all.length === 0) return null;
  const span = (coordinate: 0 | 1) => {
    const values = all.map((point) => point[coordinate] as number);
    return Math.max(...values) - Math.min(...values) || 1;
  };
  const [across, up] = [span(0), span(1)];
  let found: { part: string; index: number } | null = null;
  let nearest = NEAR_A_POINT;
  for (const part of lines) {
    for (const [index, [at, value]] of part.points.entries()) {
      if (value === null) continue;
      const distance = Math.hypot((at - x) / across, (value - y) / up);
      if (distance <= nearest) [found, nearest] = [{ part: part.id, index }, distance];
    }
  }
  return found;
}

/** The read-out of one point of a line: the line, where along x, its value, and what the line says of it. */
export function linePointReadOut(scene: Scene, id: string, index: number): ReadOut | null {
  const part = scene.parts.find((each): each is SceneLine => each.id === id && each.kind === "line");
  const point = part?.points[index];
  if (!part || !point || point[1] === null) return null;
  const about = part.about?.[index] ?? null;
  return {
    heading: part.name,
    rows: [
      { colour: null, value: valueText(point[0]), name: scene.axes.x.name },
      { colour: part.colour, value: valueText(point[1]), name: scene.axes.y.name },
      ...(about ? [{ colour: null, value: about, name: "" }] : []),
    ],
  };
}
