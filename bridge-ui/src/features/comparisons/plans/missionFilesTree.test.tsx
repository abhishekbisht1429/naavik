/** Missions compared: what their mission files say, as a tree. What differs is open, each line with every side's
 * value of it; what the sides say alike is folded until it is opened. */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { treeLayout } from "../../../ui/tree/layout";
import { MISSIONS_LAYOUT } from "./plansLayout";
import { NOT_SAID, type PlanSide, plansAnswer, renderPlans } from "./plansTesting";
import { lineDiffers, planTree } from "./planTree";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const TWO: PlanSide[] = [{ name: "old", from: "file:missions/sweep.yaml" }, { name: "new", from: "file:missions/wide.yaml" }];

/** A job whose time differs, with a recipe only the new one has; three lines of the job, and a whole other job,
 * said alike. */
const plans = (sides: readonly PlanSide[] = TWO) => plansAnswer(sides, [
  [["jobs", "probes", "time"], "10:00", "20:00", "10:00"],
  [["jobs", "probes", "gpus"], 1, 1, 1],
  [["jobs", "probes", "cpus"], 8, 8, 8],
  [["jobs", "probes", "partition"], "gpu", "gpu", "gpu"],
  [["jobs", "probes", "recipes", "wide", "config_file"], NOT_SAID, "configs/wide.yaml", NOT_SAID],
  [["jobs", "steady", "time"], "05:00", "05:00", "05:00"],
  [["jobs", "steady", "gpus"], 2, 2, 2],
]);

const labels = (nodes: readonly { label: string }[]) => nodes.map((node) => node.label);

test("the lines as a tree: what differs is open, what every file says alike is folded together or shut", () => {
  const answer = plans();
  expect(lineDiffers(answer.lines[0]!, [0, 1])).toBe(true);        // two values
  expect(lineDiffers(answer.lines[1]!, [0, 1])).toBe(false);       // one value
  expect(lineDiffers(answer.lines[4]!, [0, 1])).toBe(true);        // only one says it

  const tree = planTree(answer.lines, [0, 1], "mission files");
  expect([tree.lines, tree.differing]).toEqual([7, 2]);
  // Under the root: the job something differs in, then the one that is alike all through.
  expect(labels(tree.root.children)).toEqual(["job probes", "job steady"]);
  const [probes, steady] = tree.root.children;
  expect(tree.expanded.has(probes!.id)).toBe(true);
  expect(tree.expanded.has(steady!.id)).toBe(false);
  // In the open job: what differs, each its own; its three settings alike behind one node.
  expect(labels(probes!.children)).toEqual(["time", "recipe wide", "3 settings alike"]);
  const alike = probes!.children[2]!;
  // Drawn: a row per line that differs, one for what is alike, one for the job shut.
  const drawn = treeLayout(tree.root, tree.expanded);
  expect(labels(drawn.rows)).toEqual(["time", "config_file", "3 settings alike", "job steady"]);

  // A column holds one kind only: the jobs, the recipes, the settings (a job's own setting stands past the recipes').
  expect(tree.columns).toEqual(["", "job", "recipe", "setting"]);
  const kinds = new Map<number, Set<string>>();
  for (const { node } of drawn.nodes.slice(1)) kinds.set(node.depth, (kinds.get(node.depth) ?? new Set()).add(tree.of.get(node.id)!.kind));
  expect([...kinds].sort(([a], [b]) => a - b).map(([, found]) => [...found])).toEqual([["job"], ["recipe"], ["setting"]]);

  // Opened, what is alike is listed in its own column, over what folds it again; a branch clicked shut is one row.
  const opened = planTree(answer.lines, [0, 1], "mission files", new Map([[alike.id, true], [probes!.children[1]!.id, false]]));
  const rows = treeLayout(opened.root, opened.expanded).rows;
  expect(labels(rows)).toEqual(["time", "recipe wide", "gpus", "cpus", "partition", "fold the 3 alike", "job steady"]);
  expect(new Set(rows.filter((row) => ["time", "gpus", "cpus", "partition", "fold the 3 alike"].includes(row.label)).map((row) => row.depth))).toEqual(new Set([3]));
});

test("a setting is called by its whole path under its job or recipe: the keys it is nested in are no nodes of their own", () => {
  const answer = plansAnswer(TWO, [
    [["name"], "sweep", "wide"],
    [["base", "config_file"], "a.yaml", "b.yaml"],
    [["base", "engine_options", "seed"], 1, 2],
    [["jobs", "probes", "recipes", "wide", "overrides", "optimizer.lr"], 0.1, 0.2],
  ]);
  const tree = planTree(answer.lines, [0, 1], "mission files");
  const drawn = treeLayout(tree.root, tree.expanded);

  expect(tree.columns).toEqual(["", "job", "recipe", "setting"]);
  // The mission's own settings stand in the settings' column, not among the jobs.
  expect(drawn.nodes.slice(1).map(({ node }) => [node.label, node.depth])).toEqual([
    ["name", 3], ["base.config_file", 3], ["base.engine_options.seed", 3], ["job probes", 1], ["recipe wide", 2], ["changes optimizer.lr", 3],
  ]);
});

test("the mission files are drawn as a tree: each side a column in its colour, each differing line every side's value", async () => {
  const { askedPlans } = renderPlans(TWO, plans(), { layout: MISSIONS_LAYOUT });
  const panel = within(await screen.findByRole("region", { name: "The mission files" }));
  const tree = within(await panel.findByRole("img", { name: "Mission files as a tree" }));
  expect(askedPlans()[0]).toEqual({ side: ["old=file:missions/sweep.yaml", "new=file:missions/wide.yaml"] });
  expect(panel.getByLabelText("How much differs").textContent).toBe("2 of 7 lines said differently · the rest folded");

  // Each column of the tree has its name over it; each side is over its column of values, the baseline said.
  for (const name of ["job", "recipe", "setting"]) expect(tree.getByLabelText(`Column ${name}`).querySelector("text")!.lastChild!.textContent).toBe(name);
  expect(tree.getByLabelText("Side old (baseline)")).toBeTruthy();
  expect(tree.getByLabelText("Side new")).toBeTruthy();
  // A line that differs says every side's value; one only one file has says so for the other.
  expect(tree.getByLabelText("time: old 10:00 · new 20:00").hasAttribute("data-differs")).toBe(true);
  expect(tree.getByLabelText("config_file: old — · new configs/wide.yaml")).toBeTruthy();
  // What is alike is folded: not drawn until its node is clicked.
  expect(tree.queryByLabelText(/^gpus: /)).toBeNull();
  fireEvent.click(tree.getByRole("button", { name: "3 settings alike, folded" }));
  expect((await tree.findByLabelText("gpus: old 1 · new 1")).hasAttribute("data-differs")).toBe(false);
  // …and folded again.
  fireEvent.click(tree.getByRole("button", { name: "fold the 3 alike" }));
  expect(tree.queryByLabelText(/^gpus: /)).toBeNull();
  // A whole job alike is shut, and opens.
  fireEvent.click(tree.getByRole("button", { name: "job steady, folded" }));
  expect(await tree.findByLabelText("time: old 05:00 · new 05:00")).toBeTruthy();
  // An open branch folds again.
  fireEvent.click(tree.getByRole("button", { name: "job probes" }));
  expect(tree.queryByLabelText("time: old 10:00 · new 20:00")).toBeNull();
});

test("more than two missions: a column each; a side without a mission file is named with why", async () => {
  const sides: PlanSide[] = [...TWO, { name: "third", from: "file:missions/third.yaml" }, { name: "loose", from: null, problem: "its runs ran no mission file" }];
  renderPlans(sides, plans(sides), { layout: MISSIONS_LAYOUT });
  const panel = within(await screen.findByRole("region", { name: "The mission files" }));
  const tree = within(await panel.findByRole("img", { name: "Mission files as a tree" }));
  expect(tree.getByLabelText("time: old 10:00 · new 20:00 · third 10:00")).toBeTruthy();
  expect(tree.queryByLabelText("Side loose")).toBeNull();
  expect(panel.getByLabelText("Sides without a mission file").textContent).toBe("loose: no plan to compare (its runs ran no mission file)");
});
