import { describe, expect, it } from "vitest";

import { placeWithoutPlan, planOf, type RunPlan, runStrip, samePlan, stagePlace, stageSaid } from "./runStages";

const once: RunPlan = {
  iterations: 1, epochs: null, setup: ["trained_model"], pre_iteration: [], steps: ["diagram", "rollout"],
  post_iteration: ["data_recorder"], teardown: ["data_recorder", "trained_model"],
};
const pass: RunPlan = {
  iterations: 100, epochs: 1, setup: ["dataset", "data_manager", "trained_model"], pre_iteration: [],
  steps: ["load_batch", "segment", "scores"], post_iteration: ["data_recorder"], teardown: ["trained_model"],
};

describe("a run's strip", () => {
  it("has a milestone for the setup, each step and hook of its one iteration, and the wrap-up, evenly spaced", () => {
    const strip = runStrip(once);
    expect(strip.pass).toBe(false);
    expect(strip.milestones.map((each) => [each.kind, each.label])).toEqual([
      ["setup", "setup"], ["step", "diagram"], ["step", "rollout"], ["hook", "data_recorder"], ["wrap-up", "wrap-up"],
    ]);
    expect(strip.milestones.map((each) => each.from)).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
    expect(strip.milestones.at(-1)!.to).toBe(1);
  });

  it("has its iterations as one part when it runs several, called batches when they are a pass over the data", () => {
    const strip = runStrip(pass);
    expect(strip.pass).toBe(true);
    expect(strip.unit).toBe("batch");
    expect(strip.milestones.map((each) => each.label)).toEqual(["setup", "pass over the data", "wrap-up"]);
    expect(strip.chain).toEqual(["load_batch", "segment", "scores", "data_recorder"]);
    expect(runStrip({ ...pass, epochs: null }).unit).toBe("iteration");
  });
});

describe("where a run stands", () => {
  it("is nowhere before it starts and at the end once done", () => {
    expect(stagePlace(once, null).position).toBe(0);
    expect(stagePlace(once, { phase: "step", component: "diagram", iteration: 1 }, true)).toMatchObject({ position: 1, said: "done" });
  });

  it("is in the milestone of the step it runs, of one iteration", () => {
    const place = stagePlace(once, { phase: "step", component: "rollout", iteration: 1 });
    expect(place.milestone).toBe(2);
    expect(place.position).toBeCloseTo(0.5);
    expect(place.said).toBe("rollout");
  });

  it("moves through the pass by batch, and within a batch by the step it runs", () => {
    const first = stagePlace(pass, { phase: "step", component: "load_batch", iteration: 1 });
    const later = stagePlace(pass, { phase: "step", component: "scores", iteration: 50 });
    const after = stagePlace(pass, { phase: "post_iteration", component: "data_recorder", iteration: 50 });
    expect(first.milestone).toBe(1);
    expect(first.position).toBeGreaterThan(0.1);
    expect(later.position).toBeGreaterThan(first.position);
    expect(after.position).toBeGreaterThan(later.position);
    expect(after.position).toBeLessThan(0.9);
    expect(later.said).toBe("batch 50 of 100 · scores");
    expect(after.chainAt).toBe(3);
  });

  it("is in the setup while a resource is set up, and in the wrap-up while it is torn down", () => {
    const setup = stagePlace(pass, { phase: "setup", component: "trained_model", iteration: 0 });
    expect(setup.milestone).toBe(0);
    expect(setup.position).toBeLessThan(0.1);
    expect(setup.said).toBe("setup: trained_model");
    const end = stagePlace(pass, { phase: "teardown", component: "trained_model", iteration: 100 });
    expect(end.milestone).toBe(2);
    expect(end.position).toBeGreaterThan(0.9);
  });

  it("is placed by its iteration alone when its stage is none of the plan's", () => {
    const place = stagePlace(pass, { phase: "", component: "", iteration: 25 });
    expect(place.milestone).toBe(1);
    expect(place.said).toBe("batch 25 of 100");
    expect(stagePlace(pass, { phase: "", component: "", iteration: 0 }).milestone).toBe(0);
  });
});

describe("the same plan", () => {
  it("is one whose stages are the same, whatever the count of its batches", () => {
    expect(samePlan(pass, { ...pass, iterations: 37 })).toBe(true);
    expect(samePlan(pass, { ...pass, steps: ["load_batch"] })).toBe(false);
    expect(samePlan(pass, once)).toBe(false);
  });
});

describe("what a run's row says", () => {
  it("is its state, and where it is or where it stopped", () => {
    const place = stagePlace(pass, { phase: "step", component: "scores", iteration: 57 });
    expect(stageSaid("running", place)).toBe("batch 57 of 100 · scores");
    expect(stageSaid("stopping", place)).toBe("stopping · batch 57 of 100 · scores");
    expect(stageSaid("failed", stagePlace(once, { phase: "setup", component: "trained_model", iteration: 0 }))).toBe("failed in setup: trained_model");
    expect(stageSaid("cancelled", place)).toBe("cancelled in batch 57 of 100 · scores");
    expect(stageSaid("completed", place)).toBe("done");
    expect(stageSaid("queued", null)).toBe("queued");
    expect([stageSaid("running", null), stageSaid("failed", null)]).toEqual(["starting", "failed"]);   // it said nothing of where it is
  });

  it("is by its iteration for a run that said no plan", () => {
    expect(placeWithoutPlan(40, 100, false)).toMatchObject({ position: 0.4, said: "iteration 40 of 100" });
    expect(placeWithoutPlan(3, null, false)).toMatchObject({ position: 0, said: "iteration 3" });
    expect(placeWithoutPlan(null, 100, true)).toMatchObject({ position: 1, said: "done" });
  });
});

describe("a plan as the bridge sends it", () => {
  it("is read whole, and is none where none is sent", () => {
    expect(planOf({ ...pass })).toEqual(pass);
    expect(planOf({ iterations: 1 })).toEqual({ iterations: 1, epochs: null, setup: [], pre_iteration: [], steps: [], post_iteration: [], teardown: [] });
    expect([planOf(null), planOf(undefined)]).toEqual([null, null]);
  });
});
