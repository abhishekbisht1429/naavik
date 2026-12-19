import { expect, test } from "vitest";

import type { Model } from "../../api/models";
import { attemptCount, attemptKind, attemptOutcome, byLastAttempt, lastResumed, lastStarted, resourcesText, startedFrom } from "./attempts";

const attempt = (more: Partial<Model<"LaunchAttempt">> = {}): Model<"LaunchAttempt"> => ({
  attempt: 2, kind: "resume", created: null, submitted_from: null, status: "submitted", error: null,
  tasks: {}, resources: {}, overrides: [], ...more,
});
const launch = (created: string | null, attempts: Model<"LaunchAttempt">[] = []) => ({ created, attempts });

test("a launch counts itself as its first attempt, and was last resumed by its latest later one", () => {
  expect(attemptCount(launch("2026-12-01T00:00:00Z"))).toBe(1);
  const resumed = launch("2026-12-01T00:00:00Z", [attempt({ created: "2026-12-03T00:00:00Z" }), attempt({ attempt: 3, created: "2026-12-02T00:00:00Z" })]);
  expect(attemptCount(resumed)).toBe(3);
  expect(lastResumed(resumed)).toBe("2026-12-03T00:00:00Z");
  expect(lastResumed(launch("2026-12-01T00:00:00Z", [attempt()]))).toBeNull();       // recorded before attempts said when
  expect(lastStarted(launch("2026-12-01T00:00:00Z", [attempt()]))).toBe("2026-12-01T00:00:00Z");
});

test("launches come by their last attempt, newest first, then by when they were launched", () => {
  const a = { mission: "a", ...launch("2026-12-03T00:00:00Z") };
  const b = { mission: "b", ...launch("2026-12-01T00:00:00Z", [attempt({ created: "2026-12-04T00:00:00Z" })]) };
  const c = { mission: "c", ...launch(null) };
  const d = { mission: "d", ...launch("2026-12-02T00:00:00Z") };
  expect([a, c, d, b].sort(byLastAttempt).map((item) => item.mission)).toEqual(["b", "a", "d", "c"]);
});

test("an attempt says what it did, how its submission went, where each experiment started and what it asked for", () => {
  expect(attemptKind(attempt())).toBe("resumed");
  expect(attemptKind(attempt({ kind: "extend", overrides: ["+max_iterations=2000"] }))).toBe("extended with +max_iterations=2000");
  expect([attempt(), attempt({ status: "failed" }), attempt({ status: "needs reconciliation" }), attempt({ status: "submitting" })]
    .map(attemptOutcome)).toEqual(["submitted", "not submitted", "may have been submitted: check its host", "being submitted"]);
  expect(startedFrom({ group: "g", index: 0, checkpoint: "/c", iteration: 500 })).toBe("from its checkpoint at iteration 500");
  expect(startedFrom({ group: "g", index: 0, checkpoint: "/c", iteration: null })).toBe("from its checkpoint");
  expect(startedFrom({ group: "g", index: 0, checkpoint: null, iteration: null })).toBe("from its config");
  const none = { walltime: null, cpus: null, memory: null, max_parallel: null };
  expect(resourcesText(attempt({ resources: { g: { ...none, walltime: "01:00:00", cpus: 4 } } }))).toEqual(["walltime 01:00:00, 4 CPUs"]);
  expect(resourcesText(attempt({ resources: { a: { ...none, memory: "8G" }, b: none } }))).toEqual(["a: 8G memory"]);
  expect(resourcesText(attempt({ resources: { a: { ...none, max_parallel: 2 }, b: { ...none, max_parallel: 3 } } })))
    .toEqual(["a: at most 2 at once", "b: at most 3 at once"]);
});
