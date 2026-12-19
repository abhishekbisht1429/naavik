import { expect, test } from "vitest";

import { type Metrics, metricsByIteration } from "./live";

const row = (iteration: number, loss: number | null, values: Record<string, unknown> = {}): Metrics =>
  ({ iteration, loss, gradNorm: null, learningRates: null, values });

test("a resumed run's charts draw each iteration once, from its latest record, in iteration order", () => {
  const drawn = metricsByIteration([row(10, 0.5), row(20, 0.4), row(10, 0.45), row(15, 0.42)]);
  expect(drawn.map((item) => [item.iteration, item.loss])).toEqual([
    [10, 0.45],
    [15, 0.42],
    [20, 0.4],
  ]);
});

test("what each hook records at an iteration is one row: none of it is lost to another's record", () => {
  const recorded = [
    row(1, null, { "validation/kl": 2.07 }),
    row(1, null, { "dct/kl": 1.58 }),
    { ...row(1, 11.59), gradNorm: 14.5, learningRates: [4e-7, 4e-7] },
    row(500, null, { "dct/kl": 1.34 }),
    row(500, 10.32),
    // A resumed run records iteration 500 again: its value replaces the earlier one, the rest is kept.
    row(500, null, { "dct/kl": 1.3 }),
  ];

  expect(metricsByIteration(recorded)).toEqual([
    { iteration: 1, loss: 11.59, gradNorm: 14.5, learningRates: [4e-7, 4e-7], values: { "validation/kl": 2.07, "dct/kl": 1.58 } },
    { iteration: 500, loss: 10.32, gradNorm: null, learningRates: null, values: { "dct/kl": 1.3 } },
  ]);
});
