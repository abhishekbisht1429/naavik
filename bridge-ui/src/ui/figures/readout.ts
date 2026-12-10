/** What the read-out says where the pointer is: worked out from the scene,
 * so every renderer's figure reads the same. */

import { valueText } from "../format";
import type { Scene, SceneLine } from "./scene";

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

/** The read-out at `x`, `y` (values on the scene's axes; a category axis's: an index); null: nothing there. */
export function readOutAt(scene: Scene, x: number, y: number): ReadOut | null {
  if (scene.readOut === "along x") {
    const lines = scene.parts.filter((part): part is SceneLine => part.kind === "line" && part.readOut);
    const found = lines.map((part) => ({ part, point: nearest(part.points, x) })).filter((each) => each.point !== null);
    if (found.length === 0) return null;
    const at = found.reduce((best, each) => (Math.abs(each.point![0] - x) < Math.abs(best - x) ? each.point![0] : best), found[0]!.point![0]);
    return {
      heading: `${scene.axes.x.name} ${valueText(at)}`.trim(),
      rows: found.map(({ part, point }) => ({ colour: part.colour, value: valueText(point![1]), name: part.name })),
    };
  }
  for (const part of scene.parts) {
    if (part.kind === "grid") {
      const [column, row] = [Math.round(x), Math.round(y)];
      if (column < 0 || row < 0 || column >= part.columns || row >= part.rows) return null;
      const value = part.values[row * part.columns + column];
      if (value === null || value === undefined) return null;
      return {
        heading: `${scene.axes.y.name} ${labelled(scene, "y", row)}, ${scene.axes.x.name} ${labelled(scene, "x", column)}`,
        rows: [{ colour: null, value: valueText(value), name: part.name }],
      };
    }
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
