import { expect, test } from "vitest";

import { event } from "../../api/testing";
import { describe as describeEvent, foldTimeline, KEPT_EVENTS } from "./timeline";

test("each mission event says what happened", () => {
  expect(describeEvent(event("mission.submitted", 1, { experiments: ["a", "b"], jobs: { j: "1" } }))).toBe(
    "Submitted 2 experiments as 1 job",
  );
  expect(describeEvent(event("mission.attempt_started", 2, { attempt: 2, experiments: ["a"] }))).toBe(
    "Attempt 2: resubmitted 1 experiment",
  );
  expect(describeEvent(event("mission.cancel_requested", 3, { targets: ["a", "b", "c"] }))).toBe(
    "Cancel requested for 3 jobs",
  );
  expect(describeEvent(event("mission.other", 4, { x: 1 }))).toBe('mission.other {"x":1}');
});

test("the timeline keeps the latest events, and starts over on a reset", () => {
  const many = Array.from({ length: KEPT_EVENTS + 5 }, (_, index) => event("mission.submitted", index + 1));
  const kept = foldTimeline([], { events: many, reset: false });
  expect(kept).toHaveLength(KEPT_EVENTS);
  expect(kept[0]?.seq).toBe(6);
  expect(foldTimeline(kept, { events: [event("mission.submitted", 900)], reset: true }).map((item) => item.seq)).toEqual([900]);
});
