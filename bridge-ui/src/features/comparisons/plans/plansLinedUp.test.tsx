import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { FIRST, OVERVIEW, SECOND } from "../sidesTesting";
import { NOT_SAID, plansAnswer, type PlanSide, renderPlans } from "./plansTesting";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const RATES = ["jobs", "probes", "recipes", "lr", "vary", "optimizer: optimizer.kwargs.lr", "values"];
const SEEDS = ["jobs", "probes", "recipes", "lr", "vary", "session_config.rng_seed", "values"];

const TWO: PlanSide[] = [{ name: "old", from: "file:missions/sweep.yaml" }, { name: "new", from: "file:missions/probes.yaml" }];

/** Two mission files: the job both have differs in its time and in one recipe's rates, and the new one has a
 * recipe more; a job is the same in both; a job is the old one's alone. */
const twoPlans = () => plansAnswer(TWO, [
  ["name", "sweep", "probes"],
  ["jobs.probes.time", "10:00", "20:00"],
  ["jobs.probes.gpus", 1, 1],
  ["jobs.probes.recipes.lr.config_file", "configs/train.yaml", "configs/train.yaml"],
  [RATES, [0.001, 0.0001], [0.001, 0.0001, 0.00003]],
  [SEEDS, [1, 2], [1, 2]],
  ["jobs.steady.time", "1:00:00", "1:00:00"],
  ["jobs.steady.recipes.one.config_file", "configs/train.yaml", "configs/train.yaml"],
  ["jobs.long.time", "2:00:00", NOT_SAID],
  ["jobs.long.recipes.one.config_file", "configs/train.yaml", NOT_SAID],
  ["jobs.probes.recipes.wide.config_file", NOT_SAID, "configs/wide.yaml"],
  [["jobs", "probes", "recipes", "wide", "overrides", "session_config.max_iterations", "value"], NOT_SAID, 30],
]);

const panel = () => screen.findByRole("region", { name: "The plans lined up" });
const grid = async () => within(await within(await panel()).findByRole("treegrid", { name: "The two plans, line by line" }));

/** The rows as read: the baseline's cell, the cell of the side shown, and what is said of the two. */
async function rows() {
  return (await grid()).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("gridcell").map((cell) => cell.textContent));
}

test("two mission files are lined up by name: what differs is marked and says how, what is the same is folded or dim", async () => {
  const { askedPlans } = renderPlans(TWO, twoPlans());

  expect(await rows()).toEqual([
    ["name sweep", "name probes", "differs"],
    ["job probes", "job probes", ""],
    ["time 10:00", "time 20:00", "differs"],
    ["gpus 1", "gpus 1", ""],
    ["recipe lr", "recipe lr", ""],
    ["config_file configs/train.yaml", "config_file configs/train.yaml", ""],
    // A list with a value more says which.
    ["varies optimizer: optimizer.kwargs.lr 1e-3 1e-4", "varies optimizer: optimizer.kwargs.lr 1e-3 1e-4 3e-5", "a value more: 3e-5"],
    ["varies session_config.rng_seed 1 2", "varies session_config.rng_seed 1 2", ""],
    // A recipe only the new one has; a job that is the same; a job only the old one has.
    ["", "recipe wide only here", "2 lines"],
    ["job steady", "job steady", "2 lines the same"],
    ["job long only here", "", "2 lines"],
  ]);
  // Asked as the sides are.
  expect(askedPlans()[0]).toEqual({ side: ["old=file:missions/sweep.yaml", "new=file:missions/probes.yaml"] });

  // How much differs, and what each plan was read from.
  const shown = within(await panel());
  expect(shown.getByLabelText("How much differs").textContent).toBe("7 of 12 lines differ between new and old");
  expect(shown.getByRole("columnheader", { name: "The baseline's plan" }).textContent).toBe("old (baseline) · missions/sweep.yaml as written now");
  expect(shown.getByRole("columnheader", { name: "The plan of the side shown" }).textContent).toBe("new · missions/probes.yaml as written now");
  expect(shown.getByRole("link", { name: "missions/probes.yaml" }).getAttribute("href")).toBe("/missions/missions/probes.yaml");

  // A row that differs is marked; one that is the same is not; the value the other list lacks is marked in it.
  const tree = await grid();
  expect(tree.getByRole("row", { name: "time" }).getAttribute("data-differs")).toBe("here");
  expect(tree.getByRole("row", { name: "gpus" }).hasAttribute("data-differs")).toBe(false);
  const rates = tree.getByRole("row", { name: "varies optimizer: optimizer.kwargs.lr" });
  expect([...rates.querySelectorAll("[data-more]")].map((item) => item.textContent!.trim())).toEqual(["3e-5"]);
  // With two sides, who agrees is not said again.
  expect(tree.queryByLabelText("Who agrees")).toBeNull();
});

test("a branch clicked opens, and folds again: what only one plan has says so on every row", async () => {
  renderPlans(TWO, twoPlans());
  const tree = await grid();

  const wide = tree.getByRole("row", { name: "recipe wide" });
  expect(wide.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(wide);
  expect(await rows()).toEqual(expect.arrayContaining([
    ["", "recipe wide only here", ""],
    ["", "config_file configs/wide.yaml only here", ""],
    ["", "changes session_config.max_iterations 30 only here", ""],
  ]));

  // The job that differs folded by the keyboard: its rows go, and it says how much in it differs.
  fireEvent.keyDown(tree.getByRole("row", { name: "job probes" }), { key: "Enter" });
  expect(await rows()).toEqual([
    ["name sweep", "name probes", "differs"],
    ["job probes", "job probes", "4 of 7 lines differ"],
    ["job steady", "job steady", "2 lines the same"],
    ["job long only here", "", "2 lines"],
  ]);

  // The job that is the same opened: its lines, none marked.
  fireEvent.click(tree.getByRole("row", { name: "job steady" }));
  expect(await rows()).toEqual(expect.arrayContaining([["time 1:00:00", "time 1:00:00", ""], ["recipe one", "recipe one", "1 line the same"]]));
});

const THREE: PlanSide[] = [
  { name: FIRST, from: `launch:${FIRST}`, label: "#1" }, { name: SECOND, from: `launch:${SECOND}`, label: "#2" },
  { name: "now", from: "file:batch.yaml" }, { name: "one", from: null, problem: "it picks no mission file and is not one launch" },
];

const SWEEP = "groups.probes.experiments.sweep";
const WIDE = "groups.probes.experiments.wide";

/** Two launches of one mission file edited in between, the file as it is now, and a side with no plan. */
const threePlans = (baseline = 0) => plansAnswer(THREE, [
  ["groups.probes.time", "10:00", "10:00", "10:00"],
  ["groups.probes.gpus", 1, 1, 2],
  [`${SWEEP}.config`, "configs/train.yaml", "configs/train.yaml", "configs/train.yaml"],
  [[...SWEEP.split("."), "vary", "optimizer: optimizer.kwargs.lr", "values"], [0.001, 0.0001], [0.001, 0.0001], [0.001, 0.0001]],
  [`${WIDE}.config`, "configs/other.yaml", NOT_SAID, NOT_SAID],
  [[...WIDE.split("."), "vary", "session_config.rng_seed", "values"], [1, 2], NOT_SAID, NOT_SAID],
  [[...SWEEP.split("."), "overrides", "session_config.max_iterations", "value"], NOT_SAID, 30, 30],
], baseline);

test("of several sides the baseline and the side shown are lined up: a launch's plan is the file as that launch ran it, each row that differs says who agrees, and a side with no plan is named with why", async () => {
  renderPlans(THREE, threePlans(), { overview: OVERVIEW });

  expect(await rows()).toEqual([
    ["job probes", "job probes", ""],
    ["time 10:00", "time 10:00", ""],
    // The two launches agree; the file now does not.
    ["gpus 1", "gpus 1", "the same in these two#1 · #2 | now"],
    ["recipe sweep", "recipe sweep", ""],
    ["config configs/train.yaml", "config configs/train.yaml", ""],
    ["varies optimizer: optimizer.kwargs.lr 1e-3 1e-4", "varies optimizer: optimizer.kwargs.lr 1e-3 1e-4", ""],
    // The edit between the two launches: the later one and the file now have it.
    ["", "changes session_config.max_iterations 30 only here", "#1 | #2 · now"],
    ["recipe wide only here", "", "2 lines"],
  ]);
  const tree = await grid();
  expect(within(tree.getByRole("row", { name: "changes session_config.max_iterations" })).getByLabelText("Who agrees").textContent).toBe("#1 | #2 · now");
  expect(tree.getByRole("row", { name: "gpus" }).getAttribute("data-differs")).toBe("elsewhere");

  const shown = within(await panel());
  expect(shown.getByLabelText("How much differs").textContent).toBe("3 of 7 lines differ between #2 and #1 · 1 more among the other sides");
  // Each launch by its number in the mission, a link to its page.
  expect(shown.getByRole("columnheader", { name: "The baseline's plan" }).textContent).toBe("#1 (baseline) · as launch #1 ran it");
  expect(shown.getByRole("columnheader", { name: "The plan of the side shown" }).textContent).toBe("#2 · as launch #2 ran it");
  expect(shown.getByRole("link", { name: "Launch #2's page" }).getAttribute("href")).toBe(`/launches/${SECOND}`);
  // The sides not shown: what each one's plan was read from, or why it has none.
  expect(shown.getByLabelText("The other sides' plans").textContent)
    .toBe("also compared:now batch.yaml as written nowone no plan to compare (it picks no mission file and is not one launch)");
});

test("another side in focus is the one lined up with the baseline, and a launch the ring does not number is named by its id", async () => {
  renderPlans(THREE, threePlans(), { focus: 2 });

  const shown = within(await panel());
  await waitFor(() => expect(shown.getByLabelText("How much differs").textContent).toBe("4 of 7 lines differ between now and #1"));
  expect(shown.getByRole("columnheader", { name: "The baseline's plan" }).textContent).toBe("#1 (baseline) · as launch sweep-20261201…-000000000001 ran it");
  expect(shown.getByRole("columnheader", { name: "The plan of the side shown" }).textContent).toBe("now · batch.yaml as written now");
  expect(await rows()).toContainEqual(["gpus 1", "gpus 2", "differs#1 · #2 | now"]);
});

test("fewer than two plans among the two shown: a line says so and why, and nothing is lined up", async () => {
  // Why a side has none is what the bridge says of that side, whatever its notes are worded as.
  renderPlans(THREE, { ...threePlans(), problems: [] }, { focus: 3 });

  const shown = within(await panel());
  expect((await shown.findByLabelText("No two plans to line up")).textContent)
    .toBe("There are not two plans to line up · one: no plan to compare (it picks no mission file and is not one launch)");
  expect(shown.queryByRole("treegrid")).toBeNull();
  expect(shown.getByLabelText("How much differs").textContent).toBe("");
  expect(shown.queryByLabelText("The other sides' plans")).toBeNull();
  expect(shown.queryByRole("button", { name: /Text/ })).toBeNull();
});

const DIFFERENCE = "--- file:missions/sweep.yaml\n+++ file:missions/probes.yaml\n@@ -1,2 +1,2 @@\n-name: sweep\n+name: probes\n jobs:\n";

test("under the plans the text of the two is folded: opened, it is asked for and drawn as a difference, the baseline's first", async () => {
  const { askedTexts } = renderPlans(TWO, twoPlans(), { text: () => ({ difference: DIFFERENCE }) });

  const text = within(await within(await panel()).findByLabelText("The text of the two"));
  const fold = text.getByRole("button", { name: /Text/ });
  // Not asked for until it is opened.
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(askedTexts()).toEqual([]);

  fireEvent.click(fold);
  const drawn = await text.findByLabelText("How the text of new differs from that of old");
  expect(askedTexts()).toEqual([{ left: "file:missions/sweep.yaml", right: "file:missions/probes.yaml" }]);
  expect([...drawn.querySelectorAll("[data-line='removed'], [data-line='added']")].map((line) => line.textContent)).toEqual(["-name: sweep", "+name: probes"]);

  fireEvent.click(fold);
  expect(text.queryByLabelText("How the text of new differs from that of old")).toBeNull();
});

test("the text of two launches' mission files is asked as each ran it; the same text is said, and so is a text that cannot be read", async () => {
  const first = renderPlans(THREE, threePlans(), { overview: OVERVIEW, text: () => ({ same: true }) });
  let text = within(await within(await panel()).findByLabelText("The text of the two"));
  fireEvent.click(text.getByRole("button", { name: /Text/ }));
  expect(await text.findByText("the same text")).toBeTruthy();
  expect(first.askedTexts()).toEqual([{ left: `launch:${FIRST}`, right: `launch:${SECOND}` }]);
  cleanup();

  renderPlans(TWO, twoPlans(), { text: (left) => ({ problems: [`${left}: missions/sweep.yaml cannot be read (gone)`] }) });
  text = within(await within(await panel()).findByLabelText("The text of the two"));
  fireEvent.click(text.getByRole("button", { name: /Text/ }));
  expect(await text.findByText("The two texts cannot be compared: file:missions/sweep.yaml: missions/sweep.yaml cannot be read (gone)")).toBeTruthy();
  cleanup();

  // A bridge that cannot answer.
  renderPlans(TWO, twoPlans());
  text = within(await within(await panel()).findByLabelText("The text of the two"));
  fireEvent.click(text.getByRole("button", { name: /Text/ }));
  expect((await text.findByRole("alert")).textContent).toMatch(/^The texts cannot be read: /);
});

test("the plans are asked against the baseline the page names, and a bridge that cannot read them is said quietly", async () => {
  const { askedPlans } = renderPlans(THREE, undefined, { baseline: 2, focus: 0 });

  expect((await within(await panel()).findByRole("alert")).textContent).toMatch(/^The plans cannot be read: /);
  expect(askedPlans()[0]).toEqual({
    side: [`${FIRST}=launch:${FIRST}`, `${SECOND}=launch:${SECOND}`, "now=file:batch.yaml", "one=experiment:one/000"], baseline: "now",
  });
});
