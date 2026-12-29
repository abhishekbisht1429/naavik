import { expect, test } from "vitest";

import { type Box, type Line, overlaps, placeNames, placesRound } from "./names";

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

test("no name is written through a taken line or within its reach; one on a ground of its own is written over it", () => {
  const drawing = { width: 400, height: 300 };
  // Across at y 10, and down from (200, 100) to (300, 200); nothing within 2 of either.
  const lines: Line[] = [{ points: [{ x: 0, y: 10 }, { x: 180, y: 10 }], reach: 2 }, { points: [{ x: 200, y: 100 }, { x: 300, y: 200 }], reach: 2 }];
  const written = placeNames([
    { of: "through", places: [box(10, 5), box(10, 30)], givesWay: true },       // the line runs through its first place
    { of: "near", places: [box(60, 11), box(60, 13)], givesWay: true },         // a pixel under the line; then three
    { of: "grounded", places: [box(110, 5)], givesWay: true, overLines: true },
    { of: "nowhere", places: [box(140, 2)], givesWay: true },
    { of: "crossed", places: [box(240, 135), box(200, 150)], givesWay: true },  // the second is by the line, not on it
  ], lines, drawing);

  expect(written.map(({ of, at }) => [of, at.left, at.top])).toEqual([["through", 10, 30], ["near", 60, 13], ["grounded", 110, 5], ["crossed", 200, 150]]);
  // A name is still not written over one on its own ground.
  expect(placeNames([
    { of: "grounded", places: [box(110, 5)], givesWay: true, overLines: true }, { of: "over it", places: [box(120, 8)], givesWay: true, overLines: true },
  ], lines, drawing).map(({ of }) => of)).toEqual(["grounded"]);
});

test("a faint line is kept off where another place is free, and written over where none is", () => {
  const faint: Line = { points: [{ x: 0, y: 10 }, { x: 300, y: 10 }], reach: 2, faint: true };
  const strong: Line = { points: [{ x: 0, y: 100 }, { x: 300, y: 100 }], reach: 2 };
  const written = placeNames([
    { of: "moved", places: [box(10, 5), box(10, 30)], givesWay: true },
    { of: "over it", places: [box(100, 5)], givesWay: true },                 // its only place
    { of: "off the strong", places: [box(200, 95), box(200, 5)], givesWay: true },   // rather over the faint than through the strong
  ], [faint, strong], { width: 300, height: 200 });

  expect(written.map(({ of, at }) => [of, at.top])).toEqual([["moved", 30], ["over it", 5], ["off the strong", 5]]);
});

test("names of a higher priority choose first, whatever the order asked; those of one priority in the order asked", () => {
  const written = placeNames([
    { of: "last", places: [box(10, 10)], givesWay: true },
    { of: "first", places: [box(20, 12)], givesWay: true, priority: 2 },
    { of: "second", places: [box(30, 14), box(100, 14)], givesWay: true, priority: 1 },
    { of: "third", places: [box(110, 16), box(200, 16)], givesWay: true, priority: 1 },
  ], [], { width: 300, height: 200 });

  expect(written.map(({ of, at }) => [of, at.left])).toEqual([["first", 20], ["second", 100], ["third", 200]]);
});

test("the places round a dot: under it, over it, to its right, to its left, then its diagonals; none over the dot", () => {
  const places = placesRound({ x: 100, y: 100 }, 12, 40, 10);

  expect(places).toHaveLength(8);
  expect(places.slice(0, 4)).toEqual([box(80, 112), box(80, 78), box(112, 95), box(48, 95)]);
  const dot = { left: 89, right: 111, top: 89, bottom: 111 };
  for (const place of places) expect(overlaps(place, dot)).toBe(false);
  // The diagonals: under and over it, to either side of its middle.
  for (const place of places.slice(4)) {
    expect(place.top === 112 || place.bottom === 88).toBe(true);
    expect(place.left > 100 || place.right < 100).toBe(true);
  }
  expect(new Set(places.map((place) => `${place.left},${place.top}`)).size).toBe(8);
});
