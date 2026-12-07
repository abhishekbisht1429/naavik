import { expect, test } from "vitest";

import type { Metrics } from "./live";
import { latestPerIteration } from "./MetricCharts";

const row = (iteration: number, loss: number): Metrics => ({ iteration, loss, gradNorm: null, learningRates: null, values: {} });

test("a resumed run's charts draw each iteration once, from its latest record, in iteration order", () => {
  const drawn = latestPerIteration([row(10, 0.5), row(20, 0.4), row(10, 0.45), row(15, 0.42)]);
  expect(drawn.map((item) => [item.iteration, item.loss])).toEqual([
    [10, 0.45],
    [15, 0.42],
    [20, 0.4],
  ]);
});
