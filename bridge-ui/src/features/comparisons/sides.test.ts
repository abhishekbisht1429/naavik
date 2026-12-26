import { expect, test } from "vitest";

import { comparisonSearch } from "./search";
import { type Against, joinedPairs, pairsOnRing, pickedSides, type Sides, sidesOnRing, sidesQuery, splitSides } from "./sides";
import { apartSays, matchedSays, readingShort, reasonSays, relatedSays, withinSays } from "./sidesSay";

const verdict = (difference: number | null, better: number | null, kind = better === null ? "about" : "better") => ({
  verdict: kind, difference, noise: 0.008, step: null, better, margin: 0.017, cautions: [],
});

const side = (name: string, cells: number[], best: number | null = cells[0] ?? null) => ({
  name, picks: [], experiments: cells.flatMap((cell) => [`experiment:${name}/r${cell}a`, `experiment:${name}/r${cell}b`]), elsewhere: [], unplaced: [],
  runs: "training", shape: cells.length === 1 ? "point" : cells.length ? "set" : "no_runs", cells, files: [], best, low: null, high: null, not_here: [],
});

const cell = (configuration: string, name: string, mean: number) => ({
  configuration, experiments: [`experiment:${name}/${configuration}/000`, `experiment:${name}/${configuration}/001`], score: { mean, std: 0.008, n: 2 },
});

const related = (kind: string, more: Partial<Against["related"]> = {}): Against["related"] => ({ kind, common: [], stages: [], shared: [], ...more });

const against = (change: Partial<Against>): Against => ({
  related: related("side_by_side", { shared: ["file:batch.yaml"] }), reading: "matched", verdict: null, matched: null, within: null, reason: null,
  apart: [], mixed: [], ...change,
});

/** Two launches of one mission file: three configurations ran on both, one more on the second alone. */
function answer(change: Partial<Sides> = {}): Sides {
  return {
    warnings: [], outcome: { tag: "val/acc", reading: "mean_last_n", higher_is_better: true, last_n: 5 }, tags: ["val/acc"],
    sides: [side("one", [0, 1, 2], 2), side("two", [3, 4, 5, 6], 3)], baseline: 0, upto: null,
    cells: [cell("k0", "one", 0.56), cell("k1", "one", 0.61), cell("k2", "one", 0.66), cell("k0", "two", 0.72), cell("k1", "two", 0.5), cell("k2", "two", 0.66),
      cell("k3", "two", 0.6)],
    facts: [{ component: "optimizer", path: ["optimizer", "kwargs", "lr"], address: "optimizer: optimizer.kwargs.lr" }],
    starts: [], differences: [], components: [],
    against: [null, against({
      matched: { pairs: [[0, 3], [1, 4], [2, 5]], facts: [], verdicts: [verdict(0.16, 3), verdict(-0.11, 1), verdict(0, null)], of: 3, ahead: 1, clear: 1,
        behind: 1, gain: 0, unmatched: [[], [6]] },
      mixed: [0],
    })],
    shared: [], problems: [],
    ...change,
  };
}

test("each launch picked is a side (the experiments chosen of it, when some are), then each tag", () => {
  const sides = pickedSides(comparisonSearch({ mission: ["sweep-1", "sweep-2"], experiment: ["sweep-2/probes/lr/000", "sweep-2/probes/lr/001"], tag: ["first=rate"] }));
  expect(sides).toEqual([
    { name: "sweep-1", picked: { launch: "sweep-1", experiments: 0 }, targets: ["launch:sweep-1"] },
    { name: "sweep-2", picked: { launch: "sweep-2", experiments: 2 }, targets: ["experiment:sweep-2/probes/lr/000", "experiment:sweep-2/probes/lr/001"] },
    // A name the bridge reads whole: it ends at the first `=`.
    { name: "tag:first_rate", picked: { tag: "first=rate" }, targets: ["tag:first=rate"] },
  ]);
  expect(pickedSides(comparisonSearch({}))).toEqual([]);
});

test("the address keeps the baseline and the sides split, of launches and tags alone", () => {
  expect(comparisonSearch({ mission: "a", baseline: " a ", split: ["a", "a"] })).toMatchObject({ baseline: "a", split: ["a"] });
  const none = comparisonSearch({ mission: "a", baseline: "", split: [] });
  expect("baseline" in none || "split" in none).toBe(false);
  const runs = comparisonSearch({ run: "4f2a", baseline: "a", split: ["a"] });
  expect("baseline" in runs || "split" in runs).toBe(false);
});

test("the bridge is asked for the sides by name and targets, against the baseline when it is one of them, scored as the ring is", () => {
  const sides = pickedSides(comparisonSearch({ mission: ["a", "b"] }));
  expect(sidesQuery(sides, "b", { tag: "loss", higher_is_better: false, reading: "best" })).toEqual({
    side: ["a=launch:a", "b=launch:b"], baseline: "b", metric: "loss:min", reading: "best",
  });
  // A baseline no longer picked: the first is, as the bridge has it; no outcome: the bridge chooses.
  expect(sidesQuery(sides, "gone", null)).toEqual({ side: ["a=launch:a", "b=launch:b"] });
});

test("a side split is a side per configuration it has runs of, as the answer for the whole says them", () => {
  const sides = pickedSides(comparisonSearch({ mission: ["one", "two"] }));
  const parts = splitSides(sides, ["one"], answer());
  expect(parts.map((part) => part.name)).toEqual(["one~k0", "one~k1", "one~k2", "two"]);
  expect(parts[0]).toEqual({
    name: "one~k0", targets: ["experiment:one/k0/000", "experiment:one/k0/001"], picked: { launch: "one", experiments: 0 },
    part: { configuration: "k0", of: "one" },
  });
  // Not answered yet, a side not among them, or one with a single configuration: whole.
  expect(splitSides(sides, ["one"], undefined)).toEqual(sides);
  expect(splitSides(sides, ["gone"], answer())).toEqual(sides);
  expect(splitSides(sides, ["one"], answer({ sides: [side("one", [0]), side("two", [3])] }))).toEqual(sides);
});

test("a dot wears the sides with runs of its configuration; the pairs compared are joined, gold where the side is clearly ahead", () => {
  const found = answer();
  // The ring draws k3 first and one more configuration no side has runs of.
  const keys = ["k3", "k0", "k1", "k2", "other"];
  expect(sidesOnRing(found, keys)).toEqual([[1], [0, 1], [0, 1], [0, 1], []]);
  expect(joinedPairs(found, 1).map((pair) => [pair.base, pair.side, pair.ahead])).toEqual([[0, 3, true], [1, 4, false], [2, 5, false]]);
  expect(pairsOnRing(found, 1, keys).map((pair) => [pair.from, pair.to, pair.ahead])).toEqual([[1, 1, true], [2, 2, false], [3, 3, false]]);
  // A pair with a configuration the ring does not draw is left out; the baseline itself has none.
  expect(pairsOnRing(found, 1, ["k0"]).map((pair) => pair.from)).toEqual([0]);
  expect(joinedPairs(found, 0)).toEqual([]);
});

test("two configurations, or each side's best, are one pair; a side with no verdict has none", () => {
  const best = answer({ against: [null, against({ reading: "best_of_each", verdict: { ...verdict(0.06, 3), cautions: ["picked_best"] } })] });
  expect(joinedPairs(best, 1).map((pair) => [pair.base, pair.side, pair.ahead])).toEqual([[2, 3, true]]);
  const behind = answer({ against: [null, against({ reading: "pair", verdict: verdict(-0.06, 2) })] });
  expect(joinedPairs(behind, 1).map((pair) => pair.ahead)).toEqual([false]);
  const unread = answer({ against: [null, against({ reading: "unread", reason: "no metric to score by" })] });
  expect(joinedPairs(unread, 1)).toEqual([]);
  const within = answer({ against: [null, against({ reading: "within", within: { part: 3, rest: [0, 1, 2], of: 3, ahead: 3, clear: 2, behind: 0, place: 1, nearest: [], changed: null } })] });
  expect(joinedPairs(within, 1)).toEqual([]);
});

test("how two sides are related, and what sets them apart, are said as the prompt says them", () => {
  expect(relatedSays(related("side_by_side", { shared: ["file:batch.yaml", "file:configs/data.yaml"] }), "#2", "#1"))
    .toBe("#2 and #1 are side by side under batch.yaml");
  expect(relatedSays(related("side_by_side", { shared: ["launch:sweep-1"] }), "A1", "A0", () => "the launch #1"))
    .toBe("A1 and A0 are side by side under the launch #1");
  expect(relatedSays(related("under", { common: ["experiment:a/x"] }), "first-rate", "#1")).toBe("first-rate is part of #1: read against the rest of it");
  expect(relatedSays(related("holds"), "#1", "first-rate")).toBe("first-rate is part of #1: read against the rest of it");
  expect(relatedSays(related("stage", { stages: [{ relation: "trained_from", source: "launch:b", target: "launch:a", forward: true }] }), "#2", "#1"))
    .toBe("#2 was trained from #1");
  expect(relatedSays(related("apart"), "#2", "#1")).toBe("nothing in this checkout joins #2 and #1");

  const settings = (facts: readonly number[]) => facts.map((fact) => ["lr", "depth"][fact]).join(", ");
  expect(apartSays({ apart: [0], mixed: [], within: null }, settings)).toBe("They differ in lr alone.");
  expect(apartSays({ apart: [0], mixed: [1], within: null }, settings)).toBe("No one setting sets them apart: depth varies inside a side; lr differs between them.");
  expect(apartSays({ apart: [], mixed: [], within: null }, settings)).toBeNull();
  expect(reasonSays("the two sides stand for the same thing")).toBe("The two sides stand for the same thing.");
});

test("a reading is said in full beside the ring, and in a few words on the side's line", () => {
  const format = (value: number) => value.toFixed(3);
  const matched = answer().against[1]!;
  expect(matchedSays(matched.matched!, "#2", "#1", () => "nothing", format)).toBe(
    "3 pairs of configurations, each differing in nothing (the same configuration on both sides): #2 ahead in 1 of 3, past the noise in 1; "
    + "#1 ahead past the noise in 1; 0.000 better (median).");
  expect(readingShort(matched, [3, 4, 5, 6], format)).toBe("ahead in 1 of 3 · clearly in 1 · median +0.000");
  expect(readingShort(against({ reading: "best_of_each", verdict: verdict(0.027, 3) }), [3], format)).toBe("best of each: ahead by 0.027");
  expect(readingShort(against({ reading: "pair", verdict: verdict(-0.107, 0), apart: [0] }), [3], format)).toBe("1 setting apart · behind by 0.107");
  expect(readingShort(against({ reading: "pair", verdict: verdict(0.001, null) }), [3], format)).toBe("about equal");
  expect(readingShort(against({ reading: "same_runs", reason: "the two sides stand for the same thing" }), [3], format)).toBe("the same runs");
  const within = { part: 0, rest: [1, 2, 3, 4], of: 4, ahead: 1, clear: 1, behind: 3, place: 4, nearest: [], changed: null };
  expect(readingShort(against({ reading: "within", within }), [0], format)).toBe("4 of 5 in it");
  expect(withinSays(within, "A0")).toBe("A0 is 4 of 5 by its mean: ahead of 1 of 4 others (1 of them past the noise); 3 of them ahead of it past the noise.");
});
