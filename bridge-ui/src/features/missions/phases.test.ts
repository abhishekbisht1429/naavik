import { describe, expect, it } from "vitest";

import type { Model } from "../../api/models";
import { missionPhases } from "./phases";

function step(state: string, more: Partial<Model<"ExperimentState">> = {}): Model<"ExperimentState"> {
  return {
    name: "setup", values: "", variant: null, state, detail: "", attempt: null, live: false, in_queue: false,
    waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: "login", ...more,
  };
}

function status(steps: Model<"ExperimentState">[]): Model<"MissionStatus"> {
  return {
    mission: { state: "submitted", status: "submitted" }, host: {}, problem: null, experiments: [], steps,
  } as unknown as Model<"MissionStatus">;
}

describe("the setup phase", () => {
  it("is reused when every step found its environment or data ready, as before or as now", () => {
    expect(missionPhases(status([step("reused")])).setup.label).toBe("Reused");
    expect(missionPhases(status([step("already ready")])).setup.label).toBe("Reused");
  });

  it("is completed when a step built or prepared something", () => {
    expect(missionPhases(status([step("done"), step("reused", { name: "prepare-a" })])).setup.label)
      .toBe("Completed");
    expect(missionPhases(status([step("built")])).setup.label).toBe("Completed");
  });

  it("is pending while a step waits or is held, and running while one runs", () => {
    expect(missionPhases(status([step("waiting", { live: true, in_queue: true })])).setup.tone).toBe("pending");
    expect(missionPhases(status([step("held", { live: true, in_queue: true })])).setup.tone).toBe("pending");
    expect(missionPhases(status([step("running", { live: true, in_queue: true })])).setup.tone).toBe("running");
  });
});
