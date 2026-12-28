/** Where a tree drawn round its root has everything. Pure: drawn by `RoundTree`. */

import { LABEL_SIZE, textWidth } from "./frame";
import type { TreeLayout, TreeNode } from "./layout";

/** A node of the tree drawn round its root: how far out it is (its depth's circle), at which angle (radians, clockwise
 * from the right), and its name's box. */
export interface RoundNode { node: TreeNode; radius: number; angle: number; label: string; wide: number }

export interface RoundLayout {
  nodes: RoundNode[];
  /** The leaves shown (or closed branches), in order round the circle. */
  leaves: RoundNode[];
  /** Each depth's circle, the root's children's first. */
  circles: number[];
  /** Where the leaves' spokes start to carry what is drawn on them, past every name, and end. */
  from: number;
  to: number;
  /** The names are written along their spokes: too many to stand level without covering each other. */
  turned: boolean;
}

/** The height of a name's box, the least distance between two circles and the most looked for before names are turned. */
export const NAME_HEIGHT = 20;
const LEAST_STEP = 54;
const MOST_STEP = 112;
/** How long that part of a spoke is. */
const LINE = 150;

export const pointAt = (radius: number, angle: number) => ({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });

/** The tree round its root: each depth on a circle, the circles as far apart as each other, the leaves spread evenly
 * round (from the top, clockwise), a parent at the middle of its children. The circles are as close as leaves every
 * name readable. */
export function roundLayout(layout: TreeLayout, nameOf: (node: TreeNode) => string): RoundLayout {
  const count = layout.rows.length;
  const depth = Math.max(1, layout.depth);
  const at = layout.nodes.map(({ node, y }) => {
    const label = nameOf(node);
    return { node, label, wide: textWidth(label, LABEL_SIZE) + 14, angle: -Math.PI / 2 + (2 * Math.PI * (y + 0.5)) / count };
  });
  const placed = (step: number): RoundNode[] => at.map((each) => ({ ...each, radius: each.node.depth * step }));
  const clear = (nodes: RoundNode[]) => {
    const boxes = nodes.map(({ radius, angle, wide }) => ({ ...pointAt(radius, angle), wide }));
    return boxes.every((a, index) => boxes.slice(index + 1).every((b) =>
      Math.abs(a.x - b.x) >= (a.wide + b.wide) / 2 + 4 || Math.abs(a.y - b.y) >= NAME_HEIGHT + 4));
  };
  let step = LEAST_STEP;
  // (Names of hundreds of values never stand level: not looked for.)
  let level = count <= 60;
  while (level && !clear(placed(step))) {
    step += 6;
    if (step > MOST_STEP) level = false;
  }
  const widest = Math.max(...at.map((each) => each.wide));
  if (!level) {
    // Along its spoke a name is its height wide round the circle, and its length out from it.
    step = Math.max(LEAST_STEP, widest + 14);
    for (let deep = 1; deep <= depth; deep += 1) {
      const angles = at.filter((each) => each.node.depth === deep).map((each) => each.angle).sort((a, b) => a - b);
      const least = Math.min(...angles.slice(1).map((angle, index) => angle - angles[index]!));
      if (Number.isFinite(least)) step = Math.max(step, NAME_HEIGHT / (deep * least));
    }
  }
  const nodes = placed(step);
  const from = depth * step + widest / 2 + 12;
  const byId = new Map(nodes.map((each) => [each.node.id, each]));
  return { nodes, leaves: layout.rows.map((node) => byId.get(node.id)!), circles: Array.from({ length: depth }, (_, index) => (index + 1) * step),
    from, to: from + LINE, turned: !level };
}
