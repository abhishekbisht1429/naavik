import { expect, test } from "vitest";

import { recordedTree } from "../../features/experiments/recordedTree";
import { allExpanded, treeLayout } from "./layout";
import { NAME_HEIGHT, pointAt, roundLayout } from "./round";

const round = (names: string[]) => {
  const root = recordedTree("run", names);
  return roundLayout(treeLayout(root, allExpanded(root)), (node) => node.label);
};

test("the tree is round its root: a circle per depth, evenly apart, its leaves evenly round, no name on another", () => {
  const made = round(["geometry/count", "geometry/delta_dice", "geometry/dice", "geometry/iou", "loss", "masks"]);
  const step = made.circles[0]!;
  expect(made.circles).toEqual([step, 2 * step]);
  expect(made.nodes[0]).toMatchObject({ radius: 0, label: "run" });
  expect(made.nodes.every((each) => each.radius === each.node.depth * step)).toBe(true);
  const turns = made.leaves.slice(1).map((each, index) => each.angle - made.leaves[index]!.angle);
  for (const turn of turns) expect(turn).toBeCloseTo((2 * Math.PI) / 6);
  expect(made.turned).toBe(false);
  const boxes = made.nodes.map((each) => ({ ...pointAt(each.radius, each.angle), wide: each.wide }));
  boxes.forEach((a, index) => boxes.slice(index + 1).forEach((b) =>
    expect(Math.abs(a.x - b.x) >= (a.wide + b.wide) / 2 || Math.abs(a.y - b.y) >= NAME_HEIGHT).toBe(true)));
  expect(made.from).toBeGreaterThan(made.circles.at(-1)!);
});

test("more values than can stand level are written along their spokes, each with its own room round the circle", () => {
  const made = round(Array.from({ length: 80 }, (_, index) => `layers/block_${index}`));
  expect(made.turned).toBe(true);
  expect((made.circles[1]! * 2 * Math.PI) / 80).toBeGreaterThanOrEqual(NAME_HEIGHT - 1e-6);
});
