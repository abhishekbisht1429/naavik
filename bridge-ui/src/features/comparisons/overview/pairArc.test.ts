import { expect, test } from "vitest";

import { marksEnd, pairArc, ringLayout } from "./ringLayout";

/** Two starting dots across the middle from each other, each with two configurations grown from it. */
const layout = ringLayout([
  { level: 1, parent: null, start: 0, runs: 2 }, { level: 2, parent: 0, start: 0, runs: 2 }, { level: 2, parent: 0, start: 0, runs: 2 },
  { level: 1, parent: null, start: 1, runs: 2 }, { level: 2, parent: 3, start: 1, runs: 2 }, { level: 2, parent: 3, start: 1, runs: 2 },
], 760, 650);

const fromMiddle = (point: { x: number; y: number }) => Math.hypot(point.x - layout.cx, point.y - layout.cy);
const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test("a pair's arc starts and ends where its dots' marks end, and has no arrowhead", () => {
  const arc = pairArc(layout, 1, 4);
  const [a, b] = [layout.dots[1]!, layout.dots[4]!];
  expect(apart(arc.points[0]!, a)).toBeCloseTo(marksEnd(a.r, false), 5);
  expect(apart(arc.points.at(-1)!, b)).toBeCloseTo(marksEnd(b.r, false), 5);
  expect(arc.back).toBeNull();
  // The selected dot's marks reach further: its end keeps further off it.
  expect(apart(pairArc(layout, 1, 4, 4).points.at(-1)!, b)).toBeCloseTo(marksEnd(b.r, true), 5);
});

test("a pair across the middle is joined round it, never over it; no arc leaves the mission's ring", () => {
  for (const [from, to] of [[0, 3], [1, 4], [1, 5], [2, 4], [0, 4], [1, 2], [0, 1]] as const) {
    const arc = pairArc(layout, from, to);
    for (const point of arc.points) {
      expect(fromMiddle(point)).toBeGreaterThan(marksEnd(layout.middle, false) + 8);
      expect(fromMiddle(point)).toBeLessThan(layout.outer);
    }
  }
});

test("a pair on one ring is joined outside that ring, where their link (along it) is not", () => {
  const arc = pairArc(layout, 1, 2);
  const ring = fromMiddle(layout.dots[1]!);
  expect(fromMiddle(layout.dots[2]!)).toBeCloseTo(ring, 5);
  expect(fromMiddle(arc.middle)).toBeGreaterThan(ring + 8);
});
