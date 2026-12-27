import { expect, test } from "vitest";

import { allExpanded, treeLayout } from "../../ui/tree/layout";
import { batchRange, dotsOf, ITSELF, NAME_HEIGHT, pointAt, type Recorded, recordedTree, roundLayout, together } from "./recordedTree";

const said = (node: ReturnType<typeof recordedTree>): unknown => (node.children.length ? { [node.label]: node.children.map(said) } : `${node.label}=${node.run}`);
const recorded = (first: number, last: number, recorded_at: [number, number, number][]) => ({ first_iteration: first, last_iteration: last, recorded_at }) as Recorded;

test("names are split at each slash; a name that starts others is a leaf of its own under them", () => {
  expect(said(recordedTree("run", ["xyz/abc", "xyz/def", "loss", "loss/train", "a/b/c"]))).toEqual({ run: [
    { xyz: ["abc=xyz/abc", "def=xyz/def"] }, { loss: [`${ITSELF}=loss`, "train=loss/train"] }, { a: [{ b: ["c=a/b/c"] }] }] });
  const root = recordedTree("run", ["xyz/abc", "xyz/def"]);
  expect(root.runs).toEqual(["xyz/abc", "xyz/def"]);
  expect(said(recordedTree("run", ["only"]))).toEqual({ run: ["only=only"] });
});

test("the lines run over the batches the session goes through, or those recorded where that is not said", () => {
  expect(batchRange([recorded(10, 57, [])], 157)).toEqual([1, 157]);
  expect(batchRange([recorded(10, 57, []), recorded(3, 20, [])], null)).toEqual([3, 57]);
  expect(batchRange([recorded(41502, 41502, [])], 1)).toEqual([41502, 41502]);          // counted on from its checkpoint
});

test("a dot per batch in view, fewer where they would be drawn on each other", () => {
  expect(dotsOf([[1, 9, 4], [20, 22, 1]], 1, 30, 1)).toEqual([1, 5, 9, 20, 21, 22]);
  expect(dotsOf([[1, 9, 4], [20, 22, 1]], 4, 21, 1)).toEqual([5, 9, 20, 21]);
  const crowded = dotsOf([[1, 1_000_000, 1]], 1, 1_000_000, 5000);
  expect(crowded.length).toBeLessThanOrEqual(200);
  expect(crowded[1]! - crowded[0]!).toBe(5000);
  expect(together([recorded(1, 9, [[1, 9, 4]]), recorded(1, 9, [[1, 9, 4]]), recorded(2, 2, [[2, 2, 1]])])).toEqual([[1, 9, 4], [2, 2, 1]]);
});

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
