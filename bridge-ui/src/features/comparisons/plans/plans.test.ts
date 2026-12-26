import { expect, test } from "vitest";

import { agreeSays, differsSays, foldedSays, linedUp, noPlanSays, type PlanRow, rowsShown, sourceOf } from "./plans";
import { NOT_SAID, plansAnswer } from "./plansTesting";

const TWO = [{ name: "old", from: "file:missions/sweep.yaml" }, { name: "new", from: "file:missions/probes.yaml" }];

/** Two plans: a job both have (its time and one recipe's rates differ; the new one has a recipe more), a job
 * that is the same in both, and a job only the old one has. */
const LINES: [string | string[], ...unknown[]][] = [
  ["jobs.probes.time", "10:00", "20:00"],
  ["jobs.probes.gpus", 1, 1],
  ["jobs.probes.recipes.lr.config_file", "configs/train.yaml", "configs/train.yaml"],
  [["jobs", "probes", "recipes", "lr", "vary", "optimizer: optimizer.kwargs.lr", "values"], [0.001, 0.0001], [0.001, 0.0001, 0.00003]],
  [["jobs", "probes", "recipes", "lr", "vary", "session_config.rng_seed", "values"], [1, 2], [1, 2]],
  ["jobs.steady.time", "1:00:00", "1:00:00"],
  ["jobs.steady.recipes.one.config_file", "configs/train.yaml", "configs/train.yaml"],
  ["jobs.long.time", "2:00:00", NOT_SAID],
  ["jobs.long.recipes.one.config_file", "configs/train.yaml", NOT_SAID],
  ["jobs.probes.recipes.wide.config_file", NOT_SAID, "configs/wide.yaml"],
  [["jobs", "probes", "recipes", "wide", "overrides", "session_config.max_iterations", "value"], NOT_SAID, 30],
];

/** A tree of rows as text: each row's name, indented by its depth, with which of the two say it and its counts. */
function drawn(rows: readonly PlanRow[], depth = 0): string[] {
  return rows.flatMap((row) => [
    `${"  ".repeat(depth)}${row.word ? `${row.word} ` : ""}${row.name} [${row.says.map((says) => (says ? "x" : "-")).join("")}] ${row.differing}/${row.lines}`,
    ...drawn(row.children, depth + 1),
  ]);
}

test("the lines are two trees lined up: a job, a recipe and a setting a row each by its name, each saying which plan has it and how much in it differs", () => {
  const rows = linedUp(plansAnswer(TWO, LINES).lines, 0, 1);

  expect(drawn(rows)).toEqual([
    "job probes [xx] 4/7",
    "  time [xx] 1/1",
    "  gpus [xx] 0/1",
    "  recipe lr [xx] 1/3",
    "    config_file [xx] 0/1",
    // A setting and its values are one row.
    "    varies optimizer: optimizer.kwargs.lr [xx] 1/1",
    "    varies session_config.rng_seed [xx] 0/1",
    "  recipe wide [-x] 2/2",
    "    config_file [-x] 1/1",
    "    changes session_config.max_iterations [-x] 1/1",
    "job steady [xx] 0/2",
    "  time [xx] 0/1",
    "  recipe one [xx] 0/1",
    "    config_file [xx] 0/1",
    "job long [x-] 2/2",
    "  time [x-] 1/1",
    "  recipe one [x-] 1/1",
    "    config_file [x-] 1/1",
  ]);
  const rates = rows[0]!.children[2]!.children[1]!;
  expect(rates.line!.values.map((value) => value.value)).toEqual([[0.001, 0.0001], [0.001, 0.0001, 0.00003]]);
});

test("at first a branch is open where both say it and something in it differs: one all the same, or that only one has, is folded and says what is in it", () => {
  const rows = linedUp(plansAnswer(TWO, LINES).lines, 0, 1);
  const names = (opened: ReadonlyMap<string, boolean>) => rowsShown(rows, opened).map(({ row, depth, open }) => (
    `${"  ".repeat(depth)}${row.name}${row.children.length && !open ? ` (${foldedSays(row)})` : ""}`));

  expect(names(new Map())).toEqual([
    "probes", "  time", "  gpus", "  lr", "    config_file", "    optimizer: optimizer.kwargs.lr", "    session_config.rng_seed", "  wide (2 lines)",
    "steady (2 lines the same)", "long (2 lines)",
  ]);
  // One clicked open, one clicked shut.
  const [probes, steady] = [rows[0]!, rows[1]!];
  expect(names(new Map([[probes.key, false], [steady.key, true]]))).toEqual([
    "probes (4 of 7 lines differ)", "steady", "  time", "  one (1 line the same)", "long (2 lines)",
  ]);
});

test("the tree is built from the paths alone: a mission file that calls its jobs groups and its recipes experiments is drawn the same, and any other key is a row as written", () => {
  const rows = linedUp(plansAnswer(TWO, [
    ["name", "sweep", "probes"],
    ["groups.probes.experiments.lr.config", "a.yaml", "a.yaml"],
    ["groups.probes.per_experiment.gpus", 1, 2],
    // A recipe called as a well-known key is still a recipe by its name.
    ["groups.probes.experiments.vary.config", "b.yaml", "b.yaml"],
    // A setting that says more than its value keeps each on a row.
    [["groups", "probes", "experiments", "lr", "overrides", "model: depth", "value"], 12, 12],
    [["groups", "probes", "experiments", "lr", "overrides", "model: depth", "when"], "late", NOT_SAID],
  ]).lines, 0, 1);

  expect(drawn(rows)).toEqual([
    "name [xx] 1/1",
    "job probes [xx] 2/5",
    "  recipe lr [xx] 1/3",
    "    config [xx] 0/1",
    "    changes model: depth [xx] 1/2",
    "      value [xx] 0/1",
    "      when [x-] 1/1",
    "  recipe vary [xx] 0/1",
    "    config [xx] 0/1",
    "  per_experiment [xx] 1/1",
    "    gpus [xx] 1/1",
  ]);
});

test("with more sides the two shown are lined up, and a line they say alike that another side says differently is counted apart", () => {
  const sides = [{ name: "a", from: "launch:a" }, { name: "b", from: "launch:b" }, { name: "now", from: "file:batch.yaml" }, { name: "one", from: null, problem: "it picks no mission file" }];
  const plans = plansAnswer(sides, [
    ["jobs.probes.time", "10:00", "10:00", "10:00", "9:00"],
    ["jobs.probes.gpus", 1, 1, 2, 4],
    ["jobs.probes.memory", NOT_SAID, "8G", "8G", "1G"],
    ["jobs.probes.note", NOT_SAID, NOT_SAID, "kept", NOT_SAID],
  ]);
  const [probes] = linedUp(plans.lines, 0, 1);

  expect([probes!.lines, probes!.differing, probes!.elsewhere]).toEqual([4, 1, 2]);
  expect(foldedSays(probes!)).toBe("1 of 4 lines differ");
  // A side with no plan is in no group, whatever was written for it.
  expect(plans.lines.map((line) => agreeSays(line, ["A", "C", "now", "one"]))).toEqual(["A · C · now", "A · C | now", "A | C · now", "A · C | now"]);
  // What neither of the two says (another side does) is still a row.
  expect(probes!.children.map((row) => [row.name, ...row.says])).toContainEqual(["note", false, false]);
  // The same lines with the file now in focus.
  const [against] = linedUp(plans.lines, 0, 2);
  expect([against!.differing, against!.elsewhere]).toEqual([3, 0]);
  expect(noPlanSays(plans, 3)).toBe("no plan to compare (it picks no mission file)");
});

test("how two values differ is said in a few words: of two lists, the values one has more and fewer", () => {
  expect(differsSays([0.001, 0.0001], [0.001, 0.0001, 0.00003])).toBe("a value more: 3e-5");
  expect(differsSays([1, 2, 3], [1])).toBe("2 values fewer: 2, 3");
  expect(differsSays(["adam"], ["sgd"])).toBe("a value more: sgd · a value fewer: adam");
  expect(differsSays([1, 2], [2, 1])).toBe("in another order");
  expect(differsSays("10:00", "20:00")).toBe("differs");
  expect(differsSays([1, 2], 2)).toBe("differs");
});

test("what a plan was read from is a file as written now or the one a launch ran", () => {
  expect(sourceOf("file:missions/sweep.yaml")).toEqual({ file: "missions/sweep.yaml" });
  expect(sourceOf("launch:sweep-20261201T090000Z-000000000001")).toEqual({ launch: "sweep-20261201T090000Z-000000000001" });
  expect(sourceOf(null)).toBeNull();
});
