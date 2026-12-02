import { describe, expect, it } from "vitest";

import { blockedRuns, folds, rerouted, squared } from "./routes";

const straight = (points: { x: number; y: number }[]) =>
  points.slice(1).every((point, at) => Math.abs(point.x - points[at]!.x) < 0.5 || Math.abs(point.y - points[at]!.y) < 0.5);

describe("a route whose ends moved", () => {
  it("stays at right angles, leaving and arriving as it was laid out", () => {
    // Down, across, down into a box; the box was then moved right and up.
    const laid = [{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }, { x: 100, y: 100 }];
    const moved = [laid[0]!, laid[1]!, { x: 300, y: 20 }, { x: 300, y: 70 }];
    const route = squared(laid, moved);
    expect(straight(route)).toBe(true);
    expect(route[0]).toEqual(moved[0]);
    expect(route.at(-1)).toEqual(moved[3]);
    // Into the box from above, as laid out.
    expect(route.at(-2)!.x).toBe(300);
  });

  it("is left as it is when nothing moved", () => {
    const laid = [{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }];
    expect(squared(laid, laid)).toEqual(laid);
  });

  it("keeps a run across going across at both ends", () => {
    const laid = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
    const route = squared(laid, [{ x: 0, y: 0 }, { x: 100, y: 40 }]);
    expect(straight(route)).toBe(true);
    expect(route[1]!.y).toBe(0);
    expect(route.at(-2)!.y).toBe(40);
  });
});

describe("a route rerouted as its boxes are dragged", () => {
  const box = (id: string, x: number, y: number, width = 80, height = 30) => ({ id, x, y, width, height });
  // Down out of a box, across, down into another.
  const laid = [{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }, { x: 100, y: 100 }];

  it("is left as laid out when nothing moved, and moved whole when all of it moved alike", () => {
    expect(rerouted(laid, laid, () => [])).toEqual(laid);
    const shifted = laid.map((point) => ({ x: point.x + 30, y: point.y - 10 }));
    expect(rerouted(laid, shifted, () => { throw new Error("no boxes needed"); })).toEqual(shifted);
  });

  it("keeps its shape while it still runs clear", () => {
    const moved = [laid[0]!, laid[1]!, { x: 120, y: 60 }, { x: 120, y: 110 }];
    expect(rerouted(laid, moved, () => [box("a", -40, -30), box("b", 80, 110)])).toEqual(squared(laid, moved));
  });

  it("leaves its box the way it was laid out when the box is dragged past its track", () => {
    // The source dragged down past the track it left by: kept as laid, it would leave up through itself.
    const moved = [{ x: 0, y: 100 }, laid[1]!, laid[2]!, { x: 100, y: 150 }];
    const boxes = [box("source", -40, 70), box("target", 60, 150)];
    expect(blockedRuns(squared(laid, moved), boxes)).toBeGreaterThan(0);
    const route = rerouted(laid, moved, () => boxes);
    expect(blockedRuns(route, boxes)).toBe(0);
    expect(folds(route)).toBe(0);
    expect(straight(route)).toBe(true);
    // Its ends stay where they are on their boxes, left and entered as laid out: down out, down in.
    expect(route[0]).toEqual(moved[0]);
    expect(route.at(-1)).toEqual(moved[3]);
    expect(route[1]!.x).toBe(0);
    expect(route[1]!.y).toBeGreaterThan(100);
    expect(route.at(-2)!.x).toBe(100);
    expect(route.at(-2)!.y).toBeLessThan(150);
  });

  it("counts a run reversed by the next as doubling back", () => {
    expect(folds([{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 0, y: 20 }, { x: 40, y: 20 }])).toBe(1);
    expect(folds(laid)).toBe(0);
  });

  it("goes round a box left in its way", () => {
    const straightDown = [{ x: 0, y: 0 }, { x: 0, y: 200 }];
    const moved = [{ x: 0, y: 0 }, { x: 20, y: 200 }];
    const boxes = [box("source", -40, -30), box("in the way", -30, 80, 60, 40), box("target", -20, 200)];
    expect(blockedRuns(squared(straightDown, moved), boxes)).toBeGreaterThan(0);
    const route = rerouted(straightDown, moved, () => boxes);
    expect(blockedRuns(route, boxes)).toBe(0);
    expect(straight(route)).toBe(true);
    expect(route[0]).toEqual(moved[0]);
    expect(route.at(-1)).toEqual(moved[1]);
  });

  it("is the same route each time for the same boxes", () => {
    const moved = [{ x: 0, y: 100 }, laid[1]!, laid[2]!, laid[3]!];
    const boxes = [box("source", -40, 70), box("target", 60, 100)];
    expect(rerouted(laid, moved, () => boxes)).toEqual(rerouted(laid, moved, () => boxes));
  });
});
