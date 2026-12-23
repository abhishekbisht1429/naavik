import { expect, test } from "vitest";

import { linkShape, placeDotNames, placeLabels, ringLayout, type RingNode } from "./ringLayout";

// Two starting points; the first grown to level 3 along two branches, the second to level 2.
const NODES: RingNode[] = [
  { level: 1, parent: null, start: 0, runs: 2 },
  { level: 2, parent: 0, start: 0, runs: 2 },
  { level: 2, parent: 0, start: 0, runs: 2 },
  { level: 3, parent: 1, start: 0, runs: 1 },
  { level: 3, parent: 2, start: 0, runs: 3 },
  { level: 1, parent: null, start: 1, runs: 2 },
  { level: 2, parent: 5, start: 1, runs: 0 },
];
const LEVELS = NODES.map((node) => node.level);

const between = (angle: number, low: number, high: number) => {
  const turn = 2 * Math.PI;
  const offset = (value: number) => (((value - low) % turn) + turn) % turn;
  return offset(angle) <= offset(high) + 1e-9;
};

test("each configuration is on its level's ring, the rings inside the mission's, the middle inside the first", () => {
  const layout = ringLayout(NODES, 800, 700);

  expect(layout.rings).toHaveLength(3);
  for (let index = 1; index < layout.rings.length; index += 1) expect(layout.rings[index]!).toBeGreaterThan(layout.rings[index - 1]!);
  expect(layout.middle).toBeLessThan(layout.rings[0]!);
  expect(layout.rings.at(-1)!).toBeLessThan(layout.outer);
  expect(layout.outer).toBeLessThanOrEqual(350);
  layout.dots.forEach((dot, index) => {
    expect(Math.hypot(dot.x - layout.cx, dot.y - layout.cy)).toBeCloseTo(layout.rings[NODES[index]!.level - 1]!, 6);
    expect(Math.atan2(dot.y - layout.cy, dot.x - layout.cx)).toBeCloseTo(dot.angle > Math.PI ? dot.angle - 2 * Math.PI : dot.angle, 6);
  });
});

test("a configuration sits between those that grew from it, the first starting point to the left, no two dots touch", () => {
  const layout = ringLayout(NODES, 800, 700);
  const angle = (index: number) => layout.dots[index]!.angle;

  expect(Math.cos(angle(0))).toBeCloseTo(-1, 6);
  const [low, high] = [angle(1), angle(2)].sort((a, b) => a - b) as [number, number];
  expect(between(angle(0), low, high) || between(angle(0), high, low)).toBe(true);
  layout.dots.forEach((dot, index) => layout.dots.slice(index + 1).forEach((other) => {
    expect(Math.hypot(dot.x - other.x, dot.y - other.y)).toBeGreaterThan(dot.r + other.r);
  }));
});

test("a link between two dots of one ring runs along it the short way; between rings, straight", () => {
  const layout = ringLayout(NODES, 800, 700);

  const along = linkShape(layout, 1, 2, LEVELS);
  const radius = layout.rings[1]!;
  const arc = /^M([-\d.e]+),([-\d.e]+) A([-\d.e]+),([-\d.e]+) 0 0 [01] ([-\d.e]+),([-\d.e]+)$/.exec(along.d);
  expect(arc).not.toBeNull();
  expect(Number(arc![3])).toBeCloseTo(radius, 6);
  for (const [x, y] of [[arc![1], arc![2]], [arc![5], arc![6]]]) {
    expect(Math.hypot(Number(x) - layout.cx, Number(y) - layout.cy)).toBeCloseTo(radius, 4);
  }
  expect(Math.hypot(along.middle.x - layout.cx, along.middle.y - layout.cy)).toBeCloseTo(radius, 4);

  const out = linkShape(layout, 0, 1, LEVELS);
  expect(out.d).toMatch(/^M[-\d.e]+,[-\d.e]+ L[-\d.e]+,[-\d.e]+$/);
  // Its arrowhead points at the dot it goes to.
  const [to, from] = [layout.dots[1]!, layout.dots[0]!];
  const towards = (to.x - from.x) * out.tip.ux + (to.y - from.y) * out.tip.uy;
  expect(towards).toBeGreaterThan(0);
});

test("words go where they cover no dot, nothing written by a dot and no other words, when there is room", () => {
  const layout = ringLayout(NODES, 800, 700);
  const blocked = [{ x: layout.dots[0]!.x - 30, y: layout.dots[0]!.y + 20, width: 60, height: 14 }];
  const labels = [[0, 1], [0, 2], [1, 3], [2, 4], [5, 6], [1, 2]].map(([from, to]) => ({
    middle: linkShape(layout, from!, to!, LEVELS).middle, width: 120, height: 15,
  }));

  const boxes = placeLabels(labels, layout.dots, blocked);

  expect(boxes).toHaveLength(labels.length);
  const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  boxes.forEach((box, index) => {
    for (const dot of layout.dots) {
      expect(overlap(box, { x: dot.x - dot.r, y: dot.y - dot.r, width: 2 * dot.r, height: 2 * dot.r })).toBe(false);
    }
    for (const other of [...blocked, ...boxes.slice(index + 1)]) expect(overlap(box, other)).toBe(false);
  });
});

test("a dot's name is written clear of every dot and of the names before it; with no room it gives way, unless looked at", () => {
  // Many configurations on few rings in a small drawing: crowded.
  const crowded: RingNode[] = [{ level: 1, parent: null, start: 0, runs: 3 },
    ...Array.from({ length: 30 }, (_, index) => ({ level: 2 + (index % 3), parent: 0, start: 0, runs: 3 }))];
  const layout = ringLayout(crowded, 300, 260);
  const asked = crowded.map((_, index) => ({ index, width: 90, height: 13, givesWay: index !== 7 }));

  const places = placeDotNames(asked, layout.dots, [], { width: 300, height: 260 });

  const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const written = [...places.entries()];
  expect(places.has(7)).toBe(true);
  expect(written.length).toBeLessThan(crowded.length);
  written.forEach(([index, box], at) => {
    if (index === 7) return;
    for (const dot of layout.dots) expect(overlap(box, { x: dot.x - dot.r, y: dot.y - dot.r, width: 2 * dot.r, height: 2 * dot.r })).toBe(false);
    for (const [, other] of written.slice(0, at)) expect(overlap(box, other)).toBe(false);
  });
});

test("dots on neighbouring rings do not overlap, however many rings there are", () => {
  const deep: RingNode[] = Array.from({ length: 9 }, (_, index) => ({ level: index + 1, parent: index === 0 ? null : index - 1, start: 0, runs: 6 }));
  const layout = ringLayout(deep, 420, 380);
  layout.dots.forEach((dot, index) => {
    for (const other of layout.dots.slice(index + 1)) expect(Math.hypot(dot.x - other.x, dot.y - other.y)).toBeGreaterThan(dot.r + other.r);
  });
});

test("words by a link at the drawing's edge are written inside it, when there is room", () => {
  const layout = ringLayout(NODES, 800, 700);
  const edge = { x: 4, y: 350, nx: 1, ny: 0 };
  const [box] = placeLabels([{ middle: edge, width: 160, height: 15 }], layout.dots, [], { width: 800, height: 700 });

  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(800);
});
