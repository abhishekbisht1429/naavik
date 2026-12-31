/** What a tree may be split by: what ran, by the settings its runs differ in, and any other setting of theirs from
 * the one list beside every tree ("Add column"): those varied or overridden first, the rest under "More". */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json } from "../../api/testing";
import { MISSION_PATH, renderOverviewAt } from "../comparisons/overview/overviewPageTesting";
import { overviewAnswer, withAFlagAdded } from "../comparisons/overview/overviewTesting";
import type { Listed } from "./checkpointSelection";
import { ExperimentTree } from "./ExperimentTree";
import { runsOfListing } from "./experimentTree";
import { withSettings } from "./listedForTests";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const ASKED = "ask_at_launch";

/** The mission's overview with its first session file as written run by nothing: it asks for lr and for a batch size,
 * which every run was given the same. */
function asking() {
  const base = overviewAnswer();
  const written = (value: unknown) => ({ ...base.facts[0]!.values[0]!, value });
  const given = { ...written(16), origin: { kind: "override", file: null, at: null, as_written: null } };
  return overviewAnswer({
    facts: [{ ...base.facts[0]!, values: [...base.facts[0]!.values, written(ASKED)] },
      { ...base.facts[1]!, values: [...base.facts[1]!.values, base.facts[1]!.values[0]!] },
      { component: "data_manager", path: ["batch_size"], address: "data_manager: batch_size", common: true, source: false,
        values: [given, given, given, given, written(ASKED)] }],
    starts: base.starts.map((start, index) => ({ ...start, configuration: index === 0 ? 4 : start.configuration, written: [...start.written, written(ASKED)] })),
    configurations: [...base.configurations.map((each) => ({ ...each, changes: [...each.changes, 2] })),
      { ...base.configurations[0]!, experiments: [], launches: [], score: null, rank: null, key: "as-written" }],
    training_scores: [...base.training_scores, null], training_ranks: [...base.training_ranks!, null],
  });
}

const missionTree = async (overview = asking) => {
  renderOverviewAt(`/missions/${MISSION_PATH}`, overview);
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }, { timeout: 5000 }));
  return within(await screen.findByRole("img", { name: "Configurations as a tree" }));
};
const levels = (among: Pick<typeof screen, "queryAllByRole"> = screen) => among.queryAllByRole("button", { name: /^Level / })
  .map((heading) => heading.getAttribute("aria-label")!.replace(/^Level ([^:]+).*$/, "$1"));
const open = async () => { fireEvent.click(screen.getByRole("button", { name: "Add column" })); return screen.findByRole("menu"); };
const offered = () => screen.queryAllByRole("menuitem").map((item) => item.getAttribute("aria-label") ?? "More");

test("a mission's tree is of the values that ran: what a session file asks for at launch is no leaf, no value and no column", async () => {
  const tree = await missionTree();
  const drawing = screen.getByRole("img", { name: "Configurations as a tree" });
  expect(drawing.textContent).not.toContain(ASKED);
  expect(tree.getAllByRole("button", { name: /^[AB]\d / })).toHaveLength(4);
  expect(levels(tree)).not.toContain("batch_size");                      // the same in every run
  expect(screen.queryByRole("button", { name: /^not run/ })).toBeNull();

  fireEvent.click(screen.getByRole("radio", { name: "Every experiment" }));
  const axes = await screen.findByRole("img", { name: "Every experiment across the settings" });
  expect(axes.textContent).not.toContain(ASKED);
  expect(within(axes).getByLabelText("Axis lr")).toBeTruthy();
});

test("a setting added since the first runs has its column and heading in a mission's tree", async () => {
  const tree = await missionTree(withAFlagAdded);
  expect(levels(tree).sort()).toEqual(["checkpoint", "flag", "lr"]);
  expect(screen.getByRole("img", { name: "Configurations as a tree" }).textContent).toContain("not set");
});

test("a mission's tree is split by a setting every run shares: one overridden is offered first, any other under More", async () => {
  const tree = await missionTree();
  const menu = await open();
  expect(within(menu).getByText("Add column")).toBeTruthy();
  expect(offered()).toContain("Split by batch_size too");
  expect(within(menu).getByRole("menuitem", { name: "Split by batch_size too" }).textContent).toContain("overridden · 16");
  expect(offered()).not.toContain("Split by max_iterations too");
  expect(offered().at(-1)).toBe("More");

  fireEvent.click(within(menu).getByRole("menuitem", { name: /^More/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Find a setting" }), { target: { value: "nothing like it" } });
  expect(offered()).not.toContain("Split by max_iterations too");
  fireEvent.change(screen.getByRole("textbox", { name: "Find a setting" }), { target: { value: "iterations" } });
  fireEvent.click(screen.getByRole("menuitem", { name: "Split by max_iterations too" }));

  // The last column, one value for every leaf; the leaves are what they were.
  await waitFor(() => expect(levels(tree).at(-1)).toBe("max_iterations"));
  expect(tree.getAllByRole("button", { name: /^[AB]\d / })).toHaveLength(4);

  // Taken out again, it is offered again: it was never hidden in the other trees.
  fireEvent.click(tree.getByRole("button", { name: "Split no more by max_iterations" }));
  expect(levels(tree)).not.toContain("max_iterations");
  expect(Object.entries(localStorage).filter(([key]) => key.endsWith("tree:hidden-levels")).map(([, value]) => value)).not.toContain('["session_config.max_iterations"]');
});

const LAUNCH = "sweep-1";
/** A launch's two runs, apart by lr. */
const listed = (): Listed => ({
  warnings: [], mission: LAUNCH, where: "here",
  experiments: [0.1, 0.01].map((lr, index) => withSettings({
    experiment: `cpu/sweep/00${index}`, variant: [{ address: { component: "optimizer", path: ["optimizer", "kwargs", "lr"] }, value: lr }],
    checkpoints: [{ path: `/p/${index}`, iteration: 100, total_iterations: 100, created_at: null }],
  })),
});

function launchTree(config: () => Response) {
  const asked: string[] = [];
  const bridge = fakeBridge((url) => {
    if (url.pathname !== "/api/v1/comparisons/config") return undefined;
    asked.push(...url.searchParams.getAll("target"));
    return config();
  });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <ExperimentTree runs={runsOfListing(listed())} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return asked;
}

test("a launch's tree has the same list: its runs' other settings, read once it is opened", async () => {
  const fact = (component: string | null, path: string[], kind: string, ...values: unknown[]) => ({
    component, path, address: "", values: values.map((value) => ({ value, present: true, default: false, origin: { kind, file: null, at: null, as_written: null } })),
  });
  const answer: Model<"ConfigComparisonView"> = {
    experiments: ["experiment:sweep-1/cpu/sweep/000", "experiment:sweep-1/cpu/sweep/001"], groups: [], components: [], defaults_filled: true, problems: [], within: [],
    varying: [fact("optimizer", ["optimizer", "kwargs", "lr"], "vary", 0.1, 0.01)],
    shared: [fact("data_manager", ["batch_size"], "override", 16, 16), fact("model", ["heads"], "session", 8, 8)],
  };
  const asked = launchTree(() => json(answer));
  expect(levels()).toEqual(["lr"]);
  expect(asked).toEqual([]);

  const menu = await open();
  const batch = await within(menu).findByRole("menuitem", { name: "Split by batch_size too" });
  expect(asked).toEqual([`launch:${LAUNCH}`]);
  expect(offered()).toEqual(["Split by batch_size too", "More"]);        // lr is a column already
  fireEvent.click(batch);
  await waitFor(() => expect(levels()).toEqual(["lr", "batch_size"]));
  expect(screen.getAllByRole("treeitem", { name: /cpu\/sweep\/00\d/ })).toHaveLength(2);

  fireEvent.click(screen.getByRole("button", { name: "Split no more by batch_size" }));
  expect(levels()).toEqual(["lr"]);
});

test("a launch whose configurations cannot be read says so in the list", async () => {
  launchTree(() => json({ detail: "no such launch" }, 404));
  const menu = await open();
  expect(await within(menu).findByText("the other settings cannot be read")).toBeTruthy();
});
