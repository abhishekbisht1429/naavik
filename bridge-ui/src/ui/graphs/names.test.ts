import { expect, test } from "vitest";

import { type Box, nameFitsAbove, placeNames } from "./names";

const box = (left: number, top: number, width = 40, height = 10): Box => ({ left, right: left + width, top, bottom: top + height });

test("each name takes the first of its places that is free, in the order asked; one that gives way is written only there", () => {
  const taken = [box(0, 0, 20, 20)];
  const written = placeNames([
    { of: "first", places: [box(10, 5), box(30, 5)], givesWay: false },   // its first place is taken: its second
    { of: "second", places: [box(35, 8)], givesWay: true },               // over the first: not written
    { of: "third", places: [box(100, 50)], givesWay: true },
    { of: "fourth", places: [box(110, 52)], givesWay: false },            // nowhere free: where first asked, all the same
  ], taken, { width: 300, height: 200 });
  expect(written.map(({ of, at }) => [of, at.left])).toEqual([["first", 30], ["third", 100], ["fourth", 110]]);
});

test("a place past the drawing's edge is not free", () => {
  const drawing = { width: 300, height: 200 };
  expect(placeNames([{ of: "out", places: [box(280, 0)], givesWay: true }], [], drawing)).toEqual([]);
  expect(placeNames([{ of: "below", places: [box(10, 195)], givesWay: true }], [], drawing)).toEqual([]);
  expect(placeNames([{ of: "in", places: [box(-5, 0), box(5, 0)], givesWay: true }], [], drawing).map(({ at }) => at.left)).toEqual([5]);
});

test("a ring's name is written above it only on a ring at least half as wide as the name", () => {
  expect(nameFitsAbove(100, 25)).toBe(true);
  expect(nameFitsAbove(100, 24)).toBe(false);
});
