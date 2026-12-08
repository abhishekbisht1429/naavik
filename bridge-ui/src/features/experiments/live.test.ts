import { expect, test } from "vitest";

import { event } from "../../api/testing";
import { foldLive, KEPT_METRICS, NOT_LIVE, progressTone, valueNames } from "./live";

const batch = (...events: ReturnType<typeof event>[]) => ({ events, reset: false });

test("progress and metrics say where the session is", () => {
  const live = foldLive(
    NOT_LIVE,
    batch(
      event("session.metrics", 1, { iteration: 10, max_iterations: 100, loss: 0.5, grad_norm: 2, lrs: [0.001], values: { acc: 0.7 } }),
      event("session.progress", 2, { iteration: 12, per_second: 3.5, stage: "training" }),
      event("session.metrics", 3, { iteration: 20, loss: 0.4, values: { acc: 0.8, f1: 0.6 } }),
      event("log.message", 4, { message: "ignored" }),
    ),
  );
  expect(live.progress).toEqual({ iteration: 12, perSecond: 3.5, stage: "training" });
  expect(live.maxIterations).toBe(100); // kept from the metrics that knew it
  expect(live.metrics.map((row) => [row.iteration, row.loss, row.gradNorm, row.learningRates])).toEqual([
    [10, 0.5, 2, [0.001]],
    [20, 0.4, null, null],
  ]);
  expect(valueNames(live.metrics)).toEqual(["acc", "f1"]);
});

test("a run's ending is told, and a new attempt clears it", () => {
  let live = foldLive(NOT_LIVE, batch(event("run.stopping", 1, { reason: "no_progress" })));
  expect(live.stopping).toBe("no_progress");
  live = foldLive(live, batch(event("run.finished", 2, { status: "failed", error: "boom" })));
  expect([live.stopping, live.finished]).toEqual([null, { status: "failed", error: "boom" }]);
  live = foldLive(live, batch(event("run.started", 3, { attempt: 2 })));
  expect([live.stopping, live.finished]).toEqual([null, null]);
});

test("the metrics kept are the latest, and a reset starts over", () => {
  const many = Array.from({ length: KEPT_METRICS + 3 }, (_, index) => event("session.metrics", index + 1, { iteration: index }));
  const live = foldLive(NOT_LIVE, batch(...many));
  expect(live.metrics).toHaveLength(KEPT_METRICS);
  expect(live.metrics[0]?.iteration).toBe(3);
  const reset = foldLive(live, { events: [event("session.progress", 1, { iteration: 1 })], reset: true });
  expect(reset.metrics).toEqual([]);
  expect(reset.progress?.iteration).toBe(1);
});

test("the data files written are kept in order, across batches, until the stream starts again", () => {
  const written = (seq: number, iteration: number) =>
    event("session.data_saved", seq, { name: "attention", iteration, path: `data/attention/${iteration}.npy`, kind: "tensor", shape: [2], dtype: "float32" });
  const first = foldLive(NOT_LIVE, batch(written(1, 1), event("session.progress", 2, { iteration: 1 }), written(3, 2)));
  const second = foldLive(first, batch(written(4, 2)));                                 // resumed: written again
  expect(second.saved.map((file) => [file.iteration, file.path])).toEqual([
    [1, "data/attention/1.npy"], [2, "data/attention/2.npy"], [2, "data/attention/2.npy"],
  ]);
  expect(second.progress?.iteration).toBe(1);
  expect(foldLive(second, { events: [written(9, 5)], reset: true }).saved.map((file) => file.iteration)).toEqual([5]);
});

test("its progress has the colour of how its run is going", () => {
  const running = { stopping: null, finished: null };
  expect(progressTone(running, null, false)).toBe("highlight");
  expect(progressTone({ ...running, stopping: "max_iterations" }, null, false)).toBe("orange");
  expect(progressTone({ ...running, finished: { status: "ok", error: null } }, "done", true)).toBe("green");
  // Stopped, whatever stopped it: failed, interrupted, cancelled, or ended with no word from its run.
  expect(progressTone({ ...running, finished: { status: "failed", error: "boom" } }, "failed", false)).toBe("red");
  expect(progressTone({ ...running, stopping: "interrupted" }, "interrupted", false)).toBe("red");
  expect(progressTone(running, "cancelled", false)).toBe("red");
});
