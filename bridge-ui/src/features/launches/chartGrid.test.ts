import { expect, test } from "vitest";

import { heightNear, heightStep, LAYOUTS, LEAST_HEIGHT, MOST_HEIGHT, sizeOf, SPANS, spanNear, spanStep } from "./chartGrid";

test("a chart's size: its own where it has one, else its layout's", () => {
  expect(sizeOf({ span: null, height: null }, "grid")).toEqual({ span: 6, height: null });
  expect(sizeOf({ span: 9, height: null }, "compact")).toEqual({ span: 9, height: LAYOUTS.compact.height });
  expect(sizeOf({ span: null, height: 400 }, "list")).toEqual({ span: 12, height: 400 });
});

test("a width snaps to the nearest span: a quarter, a third, a half, two thirds, three quarters or all", () => {
  // 12 columns of 90 px with 10 px between: a span of n is 100n - 10 wide.
  const near = (width: number) => spanNear(width, 1190, 10);
  expect([590, 560, 640, 390, 290, 120, 1190, 5000, 880].map(near)).toEqual([6, 6, 6, 4, 3, 3, 12, 12, 9]);
  expect(SPANS.map((span) => near(100 * span - 10))).toEqual([...SPANS]);
});

test("a step wider or narrower is the next span that way; at either end, that end; between spans, the next one", () => {
  expect([spanStep(6, 1), spanStep(6, -1), spanStep(12, 1), spanStep(3, -1)]).toEqual([8, 4, 12, 3]);
  expect([spanStep(5, 1), spanStep(5, -1), spanStep(13, -1)]).toEqual([6, 4, 12]);
});

test("heights go in 40 px steps, from the least to the most", () => {
  expect([heightNear(299), heightNear(319), heightNear(321), heightNear(10), heightNear(99_999)]).toEqual([280, 320, 320, LEAST_HEIGHT, MOST_HEIGHT]);
  expect([heightStep(300, 1), heightStep(300, -1), heightStep(320, 1), heightStep(320, -1)]).toEqual([320, 280, 360, 280]);
  expect([heightStep(LEAST_HEIGHT, -1), heightStep(MOST_HEIGHT, 1)]).toEqual([LEAST_HEIGHT, MOST_HEIGHT]);
});
