/** A tree's column can be hidden: the tree is split by that setting no more, and the setting stays hidden in every
 * tree (a launch's runs, a mission's configurations) until it is shown again. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { rememberedBefore } from "../../ui/kept";
import { MISSION_PATH, renderOverviewAt } from "../comparisons/overview/overviewPageTesting";
import type { Listed } from "./checkpointSelection";
import { ExperimentTree } from "./ExperimentTree";
import { experimentTree, runsOfListing, withoutHidden } from "./experimentTree";
import { HIDDEN_LEVELS } from "./hiddenLevels";
import { withSettings } from "./listedForTests";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const LR = { component: "optimizer", path: ["optimizer", "kwargs", "lr"] };
const WORKERS = { component: "dataloader", path: ["num_workers"] };
const LR_NAME = "optimizer:optimizer.kwargs.lr";
const WORKERS_NAME = "dataloader:num_workers";

/** Two learning rates, each run with 4 and with 8 workers: four runs of `mission`. */
function sweep(mission = "train-1"): Listed {
  return {
    warnings: [], mission, where: "here",
    experiments: [0.1, 0.01].flatMap((lr, l) => [4, 8].map((workers, w) => withSettings({
      experiment: `cpu/sweep/00${l * 2 + w}`, variant: [{ address: LR, value: lr }, { address: WORKERS, value: workers }],
      checkpoints: [{ path: `/p/${l}${w}`, iteration: 100, total_iterations: 100, created_at: null }],
    }))),
  };
}

const show = (element: React.ReactElement) => render(<MantineProvider>{element}</MantineProvider>);
const headings = () => screen.queryAllByRole("button", { name: /^Level / }).map((heading) => heading.getAttribute("data-level"));

test("a tree without a hidden level is split by it no more: its runs stand together under what else tells them apart", () => {
  const made = runsOfListing(sweep());
  const { made: shown, left } = withoutHidden(made, [WORKERS_NAME, "model:never_varied"]);
  expect(left).toEqual([WORKERS_NAME]);                                   // only what this tree's runs differ in
  const root = experimentTree(shown);
  expect(root.children.map((child) => [child.level, child.label, child.runs.length])).toEqual([[LR_NAME, "0.01", 2], [LR_NAME, "0.1", 2]]);
  expect(root.children[0]!.children.map((leaf) => leaf.run)).toEqual(["cpu/sweep/002", "cpu/sweep/003"]);   // side by side, by name
  expect(withoutHidden(made, []).made).toBe(made);
});

test("a column's × hides it, a button shows it again, and it stays hidden in another launch's tree", () => {
  const first = show(<ExperimentTree runs={runsOfListing(sweep())} />);
  expect(headings()).toEqual(expect.arrayContaining([LR_NAME, WORKERS_NAME]));

  fireEvent.click(screen.getByRole("button", { name: "Split no more by num_workers" }));
  expect(headings()).toEqual([LR_NAME]);
  expect(screen.getAllByRole("treeitem", { name: /cpu\/sweep\/00\d/ })).toHaveLength(4);          // every run still there
  first.unmount();

  show(<ExperimentTree runs={runsOfListing(sweep("train-2"))} />);       // another launch: the setting is hidden there too
  expect(headings()).toEqual([LR_NAME]);
  fireEvent.click(screen.getByRole("button", { name: "Show the num_workers column" }));
  expect(headings()).toEqual(expect.arrayContaining([LR_NAME, WORKERS_NAME]));
  expect(screen.queryByRole("button", { name: "Show the num_workers column" })).toBeNull();
});

test("a mission's tree hides a setting's column too, under the name a launch's tree hides it by, and offers it again beside its headings", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  expect(tree.getByRole("button", { name: /^Level lr/ })).toBeTruthy();

  fireEvent.click(tree.getByRole("button", { name: "Split no more by lr" }));
  expect(tree.queryByRole("button", { name: /^Level lr/ })).toBeNull();
  for (const name of ["A0", "A1", "B0", "B1"]) expect(tree.getByRole("button", { name: new RegExp(`^${name} `) })).toBeTruthy();
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((key) => key.endsWith(HIDDEN_LEVELS))!)!)).toEqual([LR_NAME]);     // by the setting's name, as a launch's tree hides it

  fireEvent.click(screen.getByRole("button", { name: "Add a column" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Split by lr too" }));
  expect(await tree.findByRole("button", { name: /^Level lr/ })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Split by lr too" })).toBeNull());
});

test("a setting's axis of every experiment is hidden by its ×, as a column of the tree with it, and shown again from the list of what is hidden", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Every experiment" }));
  const axes = within(await screen.findByRole("img", { name: "Every experiment across the settings" }));
  expect(axes.getByLabelText("Axis lr")).toBeTruthy();
  expect(axes.queryByRole("button", { name: "Hide the launch axis" })).toBeNull();        // a launch is no setting
  expect(screen.queryByRole("button", { name: "Show an axis hidden" })).toBeNull();        // nothing hidden: no list

  fireEvent.click(axes.getByRole("button", { name: "Hide the lr axis" }));
  expect(axes.queryByLabelText("Axis lr")).toBeNull();
  expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((key) => key.endsWith(HIDDEN_LEVELS))!)!)).toEqual([LR_NAME]);
  // The tree on the same page is split by it no more.
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  await waitFor(() => expect(tree.queryByRole("button", { name: /^Level lr/ })).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Show an axis hidden" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Show the lr axis" }));
  expect(await axes.findByLabelText("Axis lr")).toBeTruthy();
  expect(await tree.findByRole("button", { name: /^Level lr/ })).toBeTruthy();
});

test("what was hidden before is hidden when a tree opens", () => {
  rememberedBefore(HIDDEN_LEVELS, [LR_NAME]);
  show(<ExperimentTree runs={runsOfListing(sweep())} />);
  expect(headings()).toEqual([WORKERS_NAME]);
  expect(screen.getByRole("button", { name: "Show the lr column" })).toBeTruthy();
});
