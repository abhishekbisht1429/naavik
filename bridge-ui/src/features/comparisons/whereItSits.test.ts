import { expect, test } from "vitest";

import { changedFromFile, placeSays, sitsBars } from "./whereItSits";
import type { Against, Sides } from "./sides";

type Within = NonNullable<Against["within"]>;

const verdict = (kind: string, better: number | null) => ({ verdict: kind, difference: 0.01, noise: 0.002, step: null, better, margin: 0.005, cautions: [] });
const cell = (key: string, mean: number | null) => ({ configuration: key, experiments: [], score: mean === null ? null : { mean, std: 0.002, n: 2 } });
const OUTCOME = { tag: "val/acc", reading: "last", higher_is_better: true, last_n: 5 };

/** The part (cell 4, 0.559) among four others; the bridge judged it against three of them. */
const CELLS = [cell("b", 0.612), cell("c", 0.665), cell("d", 0.532), cell("e", 0.585), cell("a", 0.559)];
const WITHIN: Within = {
  part: 4, rest: [0, 1, 2, 3], of: 4, ahead: 1, clear: 1, behind: 3, place: 4, changed: null,
  nearest: [{ cell: 0, facts: [1], verdict: verdict("better", 0) }, { cell: 1, facts: [1], verdict: verdict("better", 1) }, { cell: 2, facts: [0], verdict: verdict("better", 4) }],
};

test("the whole's configurations are bars by score, the best first, the part among them; each judged says how it stands against the part", () => {
  const bars = sitsBars({ cells: CELLS, outcome: OUTCOME }, WITHIN);
  expect(bars.map((bar) => [bar.cell, bar.part, bar.stands])).toEqual([
    [1, false, "clearly ahead"], [0, false, "clearly ahead"], [3, false, null], [4, true, null], [2, false, "clearly behind"],
  ]);
  // Along the scores' track: the least at its start, the most at its end.
  expect(bars[0]!.along).toBe(1);
  expect(bars[4]!.along).toBe(0);
  expect(bars[3]!.along).toBeCloseTo((0.559 - 0.532) / (0.665 - 0.532));
});

test("lower is better turns the order; one with no score is last; about equal and one run each are said so", () => {
  const cells = [cell("b", 0.25), cell("c", null), cell("d", 0.75), cell("a", 0.5)];
  const within: Within = { ...WITHIN, part: 3, rest: [0, 1, 2], nearest: [
    { cell: 0, facts: [], verdict: verdict("about", null) }, { cell: 2, facts: [], verdict: verdict("one_run", 3) }, { cell: 1, facts: [], verdict: verdict("unknown", null) },
  ] };
  const bars = sitsBars({ cells, outcome: { ...OUTCOME, higher_is_better: false } }, within);
  expect(bars.map((bar) => [bar.cell, bar.stands, bar.along])).toEqual([[0, "about equal", 0], [3, null, 0.5], [2, "behind · one run each", 1], [1, null, null]]);
});

test("the part's place is said in a line", () => {
  expect(placeSays(WITHIN)).toBe("place 4 of 5 · ahead of 1 · clearly of 1 · 3 clearly ahead of it");
  expect(placeSays({ ...WITHIN, place: 2, of: 6, ahead: 4, clear: 0, behind: 0 })).toBe("place 2 of 7 · ahead of 4 · clearly of 0");
  expect(placeSays({ ...WITHIN, place: null, of: 0, ahead: 0, clear: 0, behind: 0 })).toBe("no score to place it by · ahead of 0 · clearly of 0");
});

test("what the part changed from its session file: the file's value as written and its own, with what sets each", () => {
  const value = (given: unknown, kind: string, file: string) => ({ value: given, present: true, default: false, origin: { kind, file, at: null, as_written: null }, node: `file:${file}` });
  const answer = {
    sides: [{ cells: [0, 1], files: [0] }, { cells: [2], files: [] }], cells: [cell("k0", 0.6), cell("k1", 0.7), cell("k1", 0.66)],
    facts: [{ component: null, path: ["steps"], address: "steps" }, { component: "optimizer", path: ["lr"], address: "optimizer: lr" }],
    starts: [{ session_file: "configs/train.yaml", commit: null, version: 1, configuration: "k0" }],
    differences: [{ fact: 1, kind: "inside", groups: [], lacking: [], values: [
      [value(0.001, "vary", "batch.yaml"), value(0.01, "vary", "batch.yaml")], [value(0.01, "vary", "batch.yaml")],
    ] }],
  } as unknown as Pick<Sides, "sides" | "cells" | "facts" | "starts" | "differences">;
  const within: Within = { ...WITHIN, part: 2, rest: [0, 1], changed: [1], nearest: [] };
  const written = { value: 0.001, present: true, default: false, origin: { kind: "session", file: "configs/train.yaml", at: null, as_written: null }, source: null };
  const overview = {
    configurations: [{ key: "k1" }, { key: "k0" }], starts: [{ configuration: 1, written: [written] }], facts: [{ address: "optimizer: lr" }],
  } as unknown as Parameters<typeof changedFromFile>[2];

  expect(changedFromFile(answer, within, overview)).toEqual([{
    fact: 1, address: "optimizer: lr", written: { value: 0.001, present: true, kind: "session", file: "configs/train.yaml" },
    ran: [{ value: 0.01, present: true, kind: "vary", file: "batch.yaml" }],
  }]);
  // No overview places the file: its own value is not read here; the part's still is.
  expect(changedFromFile(answer, within, null)![0]).toMatchObject({ written: null, ran: [{ value: 0.01 }] });
  // The whole is no session file: nothing is said to be changed from one.
  expect(changedFromFile(answer, { ...within, changed: null }, overview)).toBeNull();
  expect(changedFromFile(answer, { ...within, changed: [] }, overview)).toEqual([]);
});
