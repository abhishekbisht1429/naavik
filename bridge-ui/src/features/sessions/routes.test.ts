import { describe, expect, it } from "vitest";

import { squared } from "./routes";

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
