import { expect, test } from "vitest";

import { allExpanded, type TreeNode, treeLayout } from "../../launches/experimentTree";
import {
  configurationOf, configurationRuns, configurationTree, factLevel, FILE_LEVEL, leafConfiguration, nodeValue, offeredLevels, offeredRunLevels,
  RECIPE_LEVEL, sidesByLevel,
} from "./configurationTree";
import { overviewAnswer } from "./overviewTesting";

const leaves = (node: TreeNode): TreeNode[] => (node.children.length ? node.children.flatMap(leaves) : [node]);

test("with several session files the tree splits by the file first, then by the settings; a leaf per configuration", () => {
  const overview = overviewAnswer();
  const made = configurationRuns(overview, "sweep.yaml");

  const root = configurationTree(made);
  expect(root.label).toBe("sweep.yaml");
  expect(root.children.map((child) => [child.level, child.label])).toEqual([[FILE_LEVEL, "attn.yaml"], [FILE_LEVEL, "train.yaml"]]);
  // The files' own setting (frozen) is told by the file: not a level of its own.
  expect(treeLayout(root, allExpanded(root)).levels).toEqual([null, FILE_LEVEL, factLevel(0)]);
  expect(leaves(root).map(leafConfiguration).sort()).toEqual([0, 1, 2, 3]);
  const lr = root.children[0]!.children.map((node) => nodeValue(made, node));
  expect(lr).toEqual([0.0003, 0.001]);
});

test("a setting the files write apart is a level too where a recipe changed it", () => {
  const base = overviewAnswer();
  const frozen = base.facts[1]!;
  const overview = overviewAnswer({
    facts: [base.facts[0]!, { ...frozen, values: [frozen.values[0]!, frozen.values[1]!, frozen.values[2]!, { ...frozen.values[3]!, value: ["module.*"] }] }],
  });

  const root = configurationTree(configurationRuns(overview, "sweep.yaml"));
  expect(treeLayout(root, allExpanded(root)).levels).toContain(factLevel(1));
});

test("one session file: settings only", () => {
  const base = overviewAnswer();
  const overview = overviewAnswer({
    starts: [base.starts[0]!],
    configurations: base.configurations.map((configuration) => ({ ...configuration, start: 0 })),
  });

  const root = configurationTree(configurationRuns(overview, "sweep.yaml"));
  expect(treeLayout(root, allExpanded(root)).levels).not.toContain(FILE_LEVEL);
  expect(leaves(root)).toHaveLength(4);
});

test("a job or recipe is offered where configurations differ in it, and split by first when put first", () => {
  const overview = overviewAnswer();

  // Every experiment is of job `probes`; their recipes differ.
  expect(offeredLevels(overview)).toEqual([RECIPE_LEVEL]);
  const made = configurationRuns(overview, "sweep.yaml", [RECIPE_LEVEL]);
  const root = configurationTree(made, [RECIPE_LEVEL]);
  expect(root.children.map((child) => child.level)).toEqual([RECIPE_LEVEL, RECIPE_LEVEL, RECIPE_LEVEL, RECIPE_LEVEL]);
  expect(root.children.map((child) => child.label)).toEqual(["attn", "attn-lr", "base", "lr"]);
  // Not added: not a level.
  const without = configurationTree(configurationRuns(overview, "sweep.yaml"), [RECIPE_LEVEL]);
  expect(treeLayout(without, allExpanded(without)).levels).not.toContain(RECIPE_LEVEL);
});

test("a run level added takes each configuration apart: a leaf per group of its runs that share it, down to a run", () => {
  const overview = overviewAnswer();
  const numbers = new Map(overview.launches.map((launch, at) => [launch.launch, at + 1]));
  // What two runs differ in is offered: the launch that ran them, and the run itself.
  expect(offeredRunLevels(overview, { launchNumbers: numbers })).toEqual(expect.arrayContaining(["launch", "run"]));
  expect(offeredRunLevels(overview, { launchNumbers: numbers })).not.toContain("side");            // no sides compared

  // Not added: a run of the tree per configuration, none taken apart.
  const whole = configurationRuns(overview, "sweep.yaml");
  expect(whole.runs).toHaveLength(overview.configurations.length);
  expect(whole.parts.size).toBe(0);

  // By launch: a leaf per configuration and launch that ran it, standing for those runs.
  const byLaunch = configurationRuns(overview, "sweep.yaml", ["launch"], { launchNumbers: numbers });
  const pairs = new Set(overview.experiments.map((experiment) => `${experiment.configuration} ${experiment.launch}`));
  expect(byLaunch.parts.size).toBe(pairs.size);
  for (const [run, part] of byLaunch.parts) {
    const runs = part.map((at) => overview.experiments[at]!);
    expect(new Set(runs.map((each) => each.configuration))).toEqual(new Set([configurationOf(run)]));
    expect(new Set(runs.map((each) => each.launch)).size).toBe(1);
    expect(byLaunch.runs.find((each) => each.run === run)!.values.get("launch")).toBe(`#${numbers.get(runs[0]!.launch)}`);
  }
  expect(byLaunch.firstLevels?.[0]).toBe("launch");                                                    // first, unless ordered

  // By run: a leaf per run.
  const byRun = configurationRuns(overview, "sweep.yaml", ["launch", "run"], { launchNumbers: numbers });
  expect(byRun.parts.size).toBe(overview.experiments.length);
  expect([...byRun.parts.values()].every((part) => part.length === 1)).toBe(true);

  // Compared by the launch column: a side per launch, each run on the side of its launch.
  const sides = sidesByLevel(overview, byRun, "launch", String);
  expect(sides.map((side) => side.name).sort()).toEqual(overview.launches.map((launch) => `launch #${numbers.get(launch.launch)}`).sort());
  for (const side of sides) {
    const launch = overview.launches.find((each) => `launch #${numbers.get(each.launch)}` === side.name)!.launch;
    expect(side.targets.sort()).toEqual(overview.experiments.filter((each) => each.launch === launch).map((each) => each.experiment).sort());
  }
});

test("sides compared: the side each run is on is a level, first unless ordered, and what comparing by it compares", () => {
  const overview = overviewAnswer();
  const [first, second] = overview.launches.map((launch) => launch.launch);
  const sideOf = new Map(overview.experiments.map((experiment) => [experiment.experiment, experiment.launch === first ? "old" : "new"]));
  expect(second).toBeDefined();
  expect(offeredRunLevels(overview, { sideOf })).toContain("side");

  const made = configurationRuns(overview, "compared", ["side", "launch", "run"], { sideOf });
  expect(made.firstLevels).toEqual(expect.arrayContaining(["side", "launch"]));
  expect(made.firstLevels?.[0]).toBe("side");
  const root = configurationTree(made);
  expect(root.children.map((child) => [child.level, child.label]).sort()).toEqual([["side", "new"], ["side", "old"]]);
  // Under a side, only its runs.
  for (const child of root.children) {
    const runs = child.runs.flatMap((run) => made.parts.get(run)!.map((at) => overview.experiments[at]!));
    expect(new Set(runs.map((run) => sideOf.get(run.experiment)))).toEqual(new Set([child.label]));
  }
  expect(sidesByLevel(overview, made, "side", String).map((side) => side.name).sort()).toEqual(["side new", "side old"]);
});
