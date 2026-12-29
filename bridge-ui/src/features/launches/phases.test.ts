import { describe, expect, it } from "vitest";

import type { Model } from "../../api/models";
import { launchPhases, lineTones } from "./phases";

function step(state: string, more: Partial<Model<"ExperimentState">> = {}): Model<"ExperimentState"> {
  return {
    name: "setup", values: "", variant: null, settings: [], state, detail: "", attempt: null, live: false, in_queue: false,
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
    expect(launchPhases(status([step("reused")])).setup.label).toBe("Reused");
    expect(launchPhases(status([step("already ready")])).setup.label).toBe("Reused");
  });

  it("is completed when a step built or prepared something", () => {
    expect(launchPhases(status([step("done"), step("reused", { name: "prepare-a" })])).setup.label)
      .toBe("Completed");
    expect(launchPhases(status([step("built")])).setup.label).toBe("Completed");
  });

  it("is pending while a step waits or is held, and running while one runs", () => {
    expect(launchPhases(status([step("waiting", { live: true, in_queue: true })])).setup.tone).toBe("pending");
    expect(launchPhases(status([step("held", { live: true, in_queue: true })])).setup.tone).toBe("pending");
    expect(launchPhases(status([step("running", { live: true, in_queue: true })])).setup.tone).toBe("running");
  });
});

it("the flow goes on through a phase not required: its line has the colour that reached it", () => {
  const done = { tone: "done", label: "Completed" } as const;
  const skipped = { tone: "neutral", label: "Not required", skipped: true } as const;
  const stopped = { tone: "stopped", label: "Stopped" } as const;
  expect(lineTones({ launch: done, setup: skipped, run: stopped })).toEqual({ launch: "done", setup: "done", run: "stopped" });
  // Not skipped: a phase's own colour, the flow not reaching on.
  const blocked = { tone: "neutral", label: "Blocked" } as const;
  expect(lineTones({ launch: done, setup: blocked, run: stopped }).setup).toBe("neutral");
});
