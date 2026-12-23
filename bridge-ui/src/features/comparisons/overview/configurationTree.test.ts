import { expect, test } from "vitest";

import { allExpanded, type TreeNode, treeLayout } from "../../launches/experimentTree";
import {
  configurationRuns, configurationTree, factLevel, FILE_LEVEL, leafConfiguration, nodeValue, offeredLevels, RECIPE_LEVEL,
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
