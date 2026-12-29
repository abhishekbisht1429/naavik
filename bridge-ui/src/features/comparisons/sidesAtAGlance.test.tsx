/** Sides compared, read at a glance: the reading in a few words before its sentences, many settings counted
 * where a list would name them, what differs as a table of short values that opens to the whole, and a side's line
 * that keeps to what it is (a long path by its end, launches not here by their count). */

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { against, cellOf, comparisonsPath, FIRST, OVERVIEW, renderComparisons, SECOND, sideOf, sidesAnswer, valueOf, verdict } from "./sidesTesting";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const LONG = "campaigns/ICML/shared-components/config/experiment_2/pretraining/gmm_base.yaml";

const FACTS = [
  { component: null, path: ["role_bindings", "model"], address: "role_bindings.model" },
  { component: null, path: ["session_config", "epochs"], address: "session_config.epochs" },
  { component: "ddp", path: ["world_size"], address: "ddp: world_size" },
  { component: null, path: ["gmm_loss_logger"], address: "the gmm_loss_logger entry" },
  { component: "optimizer", path: ["optimizer", "kwargs", "lr"], address: "optimizer: optimizer.kwargs.lr" },
];

const between = (fact: number, base: unknown, side: unknown) => ({
  fact, kind: "between", values: [[valueOf(base, LONG, "include")], [valueOf(side, "configs/dct.yaml")]], groups: [[0], [1]], lacking: [],
});

/** Two launches, four settings apart and one varying inside the first; `read`: how the second reads. */
const answer = (read: Parameters<typeof against>[1], reading = "pair") => sidesAnswer({
  facts: FACTS,
  sides: [sideOf(FIRST, FIRST, [0], 0), sideOf(SECOND, SECOND, [1], 1)],
  cells: [cellOf(0, FIRST, 0.7), cellOf(2, SECOND, 0.73)],
  differences: [
    between(0, "gmm_extraction_model", "dct_extraction_model"), between(1, 15, 20), between(2, 4, 8),
    { fact: 3, kind: "between", values: [[valueOf("gmm_loss_logger", LONG)], [{ value: null, present: false, default: false, origin: null, node: null }]], groups: [[0], [1]], lacking: [] },
    { fact: 4, kind: "inside", values: [[valueOf(0.001, LONG), valueOf(0.0003, LONG)], [valueOf(0.001, "configs/dct.yaml")]], groups: [[0], [1]], lacking: [] },
  ],
  against: [null, against(reading, { apart: [0, 1, 2, 3], mixed: [4], ...read })],
});

const TWO = `/comparisons?mission=${FIRST}&mission=${SECOND}&lens=overview`;

test("the verdict says the reading in a few words first, and counts the settings a sentence would list", async () => {
  renderComparisons(TWO, () => answer({ verdict: verdict(0.03, 1) }));

  const panel = within(await screen.findByRole("region", { name: "The verdict of the sides" }));
  const short = panel.getByLabelText("The reading in short");
  expect(short.textContent).toBe("ahead by 0.030");
  expect(short.parentElement!.getAttribute("data-tone")).toBe("ahead");
  // One setting varying inside a side is named; the four between them are counted: the table under it names them.
  expect(panel.getByLabelText("How they are related").textContent).toBe(
    "#2 and #1 are side by side under missions/sweep.yaml. No one setting sets them apart: optimizer: optimizer.kwargs.lr varies inside a side; "
    + "4 settings differ between them.");
});

test("a side with no verdict says so in short, with why under it", async () => {
  renderComparisons(TWO, () => answer({ reason: "no configuration of a side has a finished run with the metric" }, "unread"));

  const panel = within(await screen.findByRole("region", { name: "The verdict of the sides" }));
  expect(panel.getByLabelText("The reading in short").textContent).toBe("not read");
  expect(panel.getByLabelText("The reading in short").parentElement!.hasAttribute("data-tone")).toBe(false);
  expect(panel.getByLabelText("Why there is no verdict").textContent).toBe("No configuration of a side has a finished run with the metric.");
});

test("what differs is a table: a setting a row, a side a column, each value in short; a row opened says the whole and the file that sets it", async () => {
  renderComparisons(TWO, () => answer({ verdict: verdict(0.03, 1) }));

  const differs = within(within(await screen.findByRole("region", { name: "The verdict of the sides" })).getByLabelText("What differs"));
  expect(differs.getByText("4 between sides · 1 inside a side")).toBeTruthy();
  const rows = [...differs.getByText("setting").closest(".mo-differ-table")!.querySelectorAll("summary")]
    .map((row) => [...row.children].slice(1).map((cell) => cell.textContent));
  expect(rows).toEqual([
    ["role_bindings.model", "gmm_extraction_model", "dct_extraction_model"],
    ["session_config.epochs", "15", "20"],
    ["ddp: world_size", "4", "8"],
    // A side that does not have the setting: a dash.
    ["the gmm_loss_logger entry", "gmm_loss_logger", "–"],
    // Several values inside a side: each of them.
    ["optimizer: optimizer.kwargs.lr", "1e-3 · 3e-4", "1e-3"],
  ]);
  // A row is closed until asked for; what it holds: each side's value in full, and the file that sets it.
  const row = differs.getByText("session_config.epochs", { selector: "summary span" }).closest("details")!;
  expect(row.open).toBe(false);
  expect(row.lastElementChild!.textContent).toBe(`session_config.epochs#115 [include: ${LONG}]#220 [session: configs/dct.yaml]`);
});

test("a side's line says a long file by its end, and launches not here by their count: opened, each by name", async () => {
  const files = [{ name: "gmm", targets: [`file:${LONG}`] }, { name: "dct", targets: ["file:missions/dct.yaml"] }];
  const gone = ["dct-20261217T210030Z-d34e3858f47f", "dct-20261217T202203Z-2e3126a1a96f"];
  renderComparisons(comparisonsPath({ sides: files, lens: "overview" }), () => sidesAnswer({
    sides: files.map((file, index) => sideOf(file.name, index ? SECOND : FIRST, [index], index, {
      picks: [{ target: file.targets[0]!, kind: "mission_file", nodes: file.targets, experiments: [] }], not_here: index ? gone : [],
    })),
    cells: [cellOf(0, FIRST, 0.7), cellOf(2, SECOND, 0.73)],
    against: [null, against("matched", {
      matched: { pairs: [], facts: [], verdicts: [], of: 0, ahead: 0, clear: 0, behind: 0, gain: null, unmatched: [[0], [1]] }, apart: [0],
    })],
  }), { overview: () => OVERVIEW });

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  const first = await frame.findByRole("listitem", { name: "Side gmm" });
  const what = within(first).getByText(/^mission file …\/experiment_2\/pretraining\/gmm_base.yaml · 2 runs of 1 configuration · 0.700$/);
  expect(what.getAttribute("title")).toBe(`mission file ${LONG}`);
  expect(within(first).queryByLabelText("What of it is not counted")).toBeNull();

  const second = within(frame.getByRole("listitem", { name: "Side dct" }));
  const missing = within(second.getByLabelText("What of it is not counted"));
  expect(missing.getByText("2 launches not here: fetch them")).toBeTruthy();
  expect(missing.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]))
    .toEqual(gone.map((launch) => [launch, `/launches/${launch}`]));
  // No pair has a score on both sides: said so, not as "ahead in 0 of 0".
  expect(second.getByLabelText("How it reads").textContent).toBe("1 setting apart · no pair scored on both sides");
});
