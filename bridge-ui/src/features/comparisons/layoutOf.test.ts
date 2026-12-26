import { expect, test } from "vitest";

import { layoutOf } from "./layoutOf";
import type { Against, SideRead, Sides } from "./sides";

const side = (...kinds: string[]): Pick<SideRead, "picks"> => ({ picks: kinds.map((kind) => ({ target: `${kind}:x`, kind, nodes: [], experiments: [] })) });

function read(reading: string, more: { related?: Partial<Against["related"]>; reason?: string } = {}): Against {
  return {
    related: { kind: "side_by_side", common: [], stages: [], shared: [], ...more.related }, reading, verdict: null, matched: null, within: null,
    reason: more.reason ?? null, apart: [], mixed: [],
  };
}

/** The second side against the first, picked as `kinds` (the baseline's, the side's) and read as `against`. */
function answered(against: Against | null, kinds: [string[], string[]] = [["launch"], ["launch"]]) {
  return { sides: kinds.map((each) => side(...each)), baseline: 0, against: [null, against] } as unknown as Pick<Sides, "sides" | "baseline" | "against">;
}

const stage = (relation: string) => ({ kind: "stage", stages: [{ relation, source: "launch:b", target: "launch:a", forward: true }] });

test("a part read within its whole is shown where it sits, whatever was picked", () => {
  expect(layoutOf(answered(read("within", { related: { kind: "under" } })), 1)).toBe("where_it_sits");
  expect(layoutOf(answered(read("within", { related: { kind: "holds" } }), [["session_file"], ["experiment", "experiment"]]), 1)).toBe("where_it_sits");
  expect(layoutOf(answered(read("within"), [["session_file"], ["included_file"]]), 1)).toBe("where_it_sits");
});

test("one trained from the other is shown before and after, however it reads", () => {
  expect(layoutOf(answered(read("pair", { related: stage("trained_from") })), 1)).toBe("before_and_after");
  expect(layoutOf(answered(read("best_of_each", { related: stage("trained_from") })), 1)).toBe("before_and_after");
  expect(layoutOf(answered(read("not_alternatives", { related: stage("trained_from"), reason: "r" })), 1)).toBe("before_and_after");
});

test("an analysis and the training it analyses, or two that are not alternatives, are shown as not two alternatives", () => {
  expect(layoutOf(answered(read("not_alternatives", { related: stage("analyses"), reason: "r" })), 1)).toBe("not_alternatives");
  expect(layoutOf(answered(read("analyses", { reason: "r" })), 1)).toBe("not_alternatives");
  expect(layoutOf(answered(read("analyses", { reason: "r" }), [["session_file"], ["session_file"]]), 1)).toBe("not_alternatives");
});

test("session files (and files they include) on both are files; mission files on both are plans", () => {
  expect(layoutOf(answered(read("matched"), [["session_file"], ["session_file"]]), 1)).toBe("files");
  expect(layoutOf(answered(read("unread", { reason: "r" }), [["session_file", "included_file"], ["included_file"]]), 1)).toBe("files");
  expect(layoutOf(answered(read("best_of_each"), [["mission_file"], ["mission_file"]]), 1)).toBe("plans");
});

test("everything else is runs against runs: runs, launches and tags; a file against a run; a session file against a mission file", () => {
  expect(layoutOf(answered(read("matched")), 1)).toBe("runs");
  expect(layoutOf(answered(read("pair"), [["experiment"], ["tag"]]), 1)).toBe("runs");
  expect(layoutOf(answered(read("pair"), [["session_file"], ["experiment"]]), 1)).toBe("runs");
  expect(layoutOf(answered(read("best_of_each"), [["session_file"], ["mission_file"]]), 1)).toBe("runs");
  expect(layoutOf(answered(read("matched"), [["session_file"], ["session_file", "launch"]]), 1)).toBe("runs");
  // Reasons that only say why there is no verdict stay where they are said: in the verdict.
  expect(layoutOf(answered(read("same_runs", { related: { kind: "same" }, reason: "r" })), 1)).toBe("runs");
  expect(layoutOf(answered(read("unread", { reason: "r" })), 1)).toBe("runs");
  // The baseline itself, and a side with nothing picked said.
  expect(layoutOf(answered(read("matched")), 0)).toBe("runs");
  expect(layoutOf(answered(read("matched"), [[], []]), 1)).toBe("runs");
});

test("the side in focus decides, against the baseline wherever it is", () => {
  const answer = { sides: [side("session_file"), side("launch"), side("session_file")], baseline: 2,
    against: [read("matched"), read("within", { related: { kind: "under" } }), null] } as unknown as Pick<Sides, "sides" | "baseline" | "against">;
  expect(layoutOf(answer, 0)).toBe("files");
  expect(layoutOf(answer, 1)).toBe("where_it_sits");
});
