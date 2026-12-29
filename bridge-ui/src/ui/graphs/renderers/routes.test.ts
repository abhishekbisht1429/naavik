/** A line's way round the circles it would cross: bent round each, clear of it, on the side away from its middle;
 * straight when it crosses none, or when the circle holds one of its ends. */

import { expect, test } from "vitest";

import { apartFrom, type Circle, type Point, routeRound } from "./routes";

const A: Point = { x: 0, y: 0 };
const B: Point = { x: 200, y: 0 };
const MARGIN = 4;
/** How far the way keeps from a circle's edge (less than nothing: it goes into it). */
const clearOf = (way: Point[], circle: Circle) => apartFrom(way, circle) - circle.r;

test("a line crossing no circle is straight", () => {
  expect(routeRound(A, B, [{ x: 100, y: 60, r: 30 }], MARGIN)).toEqual([A, B]);
  expect(routeRound(A, B, [], MARGIN)).toEqual([A, B]);
});

test("a circle on the way is gone round, clear of it, on the side away from its middle, from end to end", () => {
  for (const circle of [{ x: 100, y: 10, r: 30 }, { x: 100, y: -10, r: 30 }, { x: 60, y: 0, r: 25 }]) {
    const way = routeRound(A, B, [circle], MARGIN);
    expect([way[0], way.at(-1)]).toEqual([A, B]);
    expect(clearOf(way, circle)).toBeGreaterThan(MARGIN - 0.5);
    const side = Math.sign(way.reduce((sum, point) => sum + point.y, 0));
    // A middle on the line: on its left (up the screen, going right).
    expect(side, `round (${circle.x}, ${circle.y})`).toBe(circle.y >= 0 ? -1 : 1);
  }
});

test("a circle holding an end is not gone round", () => {
  expect(routeRound(A, B, [{ x: 10, y: 0, r: 20 }], MARGIN)).toEqual([A, B]);
  expect(routeRound(A, B, [{ x: 195, y: 5, r: 20 }], MARGIN)).toEqual([A, B]);
});

test("circles one after another are each gone round; one inside another, with it", () => {
  const two = [{ x: 60, y: 5, r: 20 }, { x: 140, y: -5, r: 20 }];
  const way = routeRound(A, B, two, MARGIN);
  for (const circle of two) expect(clearOf(way, circle)).toBeGreaterThan(MARGIN - 0.5);
  const nested = [{ x: 100, y: 0, r: 40 }, { x: 100, y: 10, r: 15 }];
  const round = routeRound(A, B, nested, MARGIN);
  for (const circle of nested) expect(clearOf(round, circle)).toBeGreaterThan(MARGIN - 0.5);
});
