import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { json } from "../../api/testing";
import { against, cellOf, comparisonsPath, FIRST, OVERVIEW, renderComparisons, SECOND, sideOf, sidesAnswer, valueOf, verdict } from "./sidesTesting";
import type { Sides } from "./sides";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const pick = (target: string, kind: string) => ({ target, kind, nodes: [target], experiments: [] });

/** Two files picked, each with the runs of one launch: the second's against the first's, pair by pair. */
function filesAnswer(kind: string, files: [string, string]): Sides {
  return sidesAnswer({
    sides: [sideOf("old", FIRST, [0, 1], 1, { picks: [pick(`file:${files[0]}`, kind)] }), sideOf("new", SECOND, [2, 3], 3, { picks: [pick(`file:${files[1]}`, kind)] })],
    cells: [cellOf(0, FIRST, 0.7), cellOf(1, FIRST, 0.73), cellOf(2, SECOND, 0.701), cellOf(3, SECOND, 0.75)],
    differences: [{ fact: 1, kind: "between", values: [[valueOf([], files[0])], [valueOf(["head.*"], files[1])]], groups: [[0], [1]], lacking: [] }],
    against: [null, against("matched", { apart: [1], matched: {
      pairs: [[0, 2], [1, 3]], facts: [1], verdicts: [verdict(0.001, null), verdict(0.02, 3)], of: 2, ahead: 2, clear: 1, behind: 0, gain: 0.012, unmatched: [[], []],
    } })],
  });
}

const filesAt = (files: [string, string]) => comparisonsPath({
  sides: [{ name: "old", targets: [`file:${files[0]}`] }, { name: "new", targets: [`file:${files[1]}`] }], lens: "overview",
});

test.each([
  ["session files", "session_file", ["configs/train.yaml", "configs/attn.yaml"] as [string, string]],
  ["mission files", "mission_file", ["missions/sweep.yaml", "missions/wide.yaml"] as [string, string]],
])("%s against each other are, for now, shown as runs are: the frame, the ring with both on it, the verdict and what differs", async (said, kind, files) => {
  renderComparisons(filesAt(files), () => filesAnswer(kind, files));

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  expect(within(await frame.findByRole("listitem", { name: "Side new" })).getByText(new RegExp(`${said.slice(0, -1)} ${files[1]} · 4 runs of 2 configurations · best 0.750`))).toBeTruthy();
  // Missions compared start with the panel beside their tree folded: opened, it is the verdict as with runs.
  if (kind === "mission_file") fireEvent.click(await screen.findByRole("button", { name: /^Open the panel: / }));
  const panel = within(await screen.findByRole("region", { name: "The verdict of the sides" }));
  expect(panel.getByLabelText("How the pairs went").textContent).toMatch(/^2 pairs of configurations, each differing in fine_tuned_model: frozen alone: new ahead in 2 of 2/);
  expect(panel.getByLabelText("What differs").textContent).toContain(`new["head.*"] [session: ${files[1]}]`);
  // Missions compared open as a tree of their launches' runs: the ring is their second view.
  if (kind === "mission_file") fireEvent.click(screen.getByRole("radio", { name: "Graph" }));
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  expect(ring.getByLabelText("Pair A1 – B1").hasAttribute("data-ahead")).toBe(true);
});

test("mission files compared open as the tree of their launches' runs, the panel beside it folded until a run is clicked", async () => {
  const files: [string, string] = ["missions/sweep.yaml", "missions/wide.yaml"];
  renderComparisons(filesAt(files), () => filesAnswer("mission_file", files));

  // The tree, not the ring: split by the launch and the run, so a leaf is a run (and by the side, where the
  // overview's runs are the sides': see `configurationTree.test`).
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  for (const level of ["launch", "run"]) expect(await tree.findByRole("button", { name: new RegExp(`^Level ${level}`) })).toBeTruthy();
  const runs = tree.getAllByRole("button", { name: /^[AB]\d · \S+ / });
  expect(runs.length).toBeGreaterThan(2);

  // Over it, as on a mission's page: the launches' history (under the mission files, which come first).
  const [files_, history, configurations] = ["The mission files", "Launch history", "Configurations"].map((name) => screen.getByRole("region", { name }));
  expect(files_!.compareDocumentPosition(history!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(history!.compareDocumentPosition(configurations!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // Beside it, folded: the strip says how the side reads. A run clicked opens it.
  expect(screen.queryByRole("region", { name: "The verdict of the sides" })).toBeNull();
  expect(screen.getByRole("button", { name: /^Open the panel: new against old/ })).toBeTruthy();
  fireEvent.click(runs[0]!);
  expect(await screen.findByRole("region", { name: "The verdict of the sides" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "The selected configuration" })).toBeTruthy();
});

// -- where it sits ------------------------------------------------------------------------------

/** B1 (its two runs picked) against the session file attn.yaml it was run from, whose other runs are of A0, A1 and
 * B0: the best of the four; judged against B0 (lr apart) and A1 (the file apart), not against A0. */
function partAnswer(): Sides {
  return sidesAnswer({
    sides: [
      sideOf("attn", SECOND, [0, 1, 2], 1, { picks: [pick("file:configs/attn.yaml", "session_file")], files: [0] }),
      sideOf("tuned", SECOND, [3], 3, { picks: [pick(`experiment:${SECOND}/c3/000`, "experiment"), pick(`experiment:${SECOND}/c3/001`, "experiment")] }),
    ],
    cells: [cellOf(0, FIRST, 0.7), cellOf(1, FIRST, 0.73), cellOf(2, SECOND, 0.71), cellOf(3, SECOND, 0.75)],
    starts: [{ session_file: "configs/attn.yaml", commit: "c2", version: 1, configuration: "train-2" }],
    differences: [{ fact: 0, kind: "inside", groups: [[0], [1]], lacking: [], values: [
      [valueOf(0.001, "configs/attn.yaml"), valueOf(0.0003, "missions/sweep.yaml", "vary")], [valueOf(0.0003, "missions/sweep.yaml", "vary")],
    ] }],
    against: [null, against("within", {
      related: { kind: "under", common: [`experiment:${SECOND}/c3/000`], stages: [], shared: [] }, mixed: [0, 1],
      within: {
        part: 3, rest: [0, 1, 2], of: 3, ahead: 3, clear: 1, behind: 0, place: 1, changed: [0],
        nearest: [{ cell: 2, facts: [0], verdict: verdict(0.04, 3, ["code"]) }, { cell: 1, facts: [1], verdict: verdict(0.02, null) }],
      },
    })],
  });
}

/** The test overview with attn.yaml's values as written said to be set by the file. */
const overviewOfFiles = () => ({
  ...OVERVIEW, starts: OVERVIEW.starts.map((start) => ({
    ...start, written: start.written.map((written) => ({ ...written, origin: { kind: "session", file: start.session_file, at: null, as_written: null } })),
  })),
});

const PART = comparisonsPath({
  sides: [{ name: "attn", targets: ["file:configs/attn.yaml"] }, { name: "tuned", targets: [`experiment:${SECOND}/c3/000`, `experiment:${SECOND}/c3/001`] }],
  lens: "overview",
});

test("a part read within its whole is shown where it sits: lit on the ring, a bar among the whole's by score, its place, the nearest, and what it changed from the file", async () => {
  renderComparisons(PART, () => partAnswer(), { overview: overviewOfFiles });

  const panel = within(await screen.findByRole("region", { name: "Where it sits" }));
  expect(panel.getByLabelText("Which is read against which").textContent).toBe("tuned against attn (baseline)");
  expect(panel.getByLabelText("How they are related").textContent).toBe("tuned is part of attn: read against the rest of it.");
  expect(panel.getByText("B1 and the 3 others of attn · val/acc")).toBeTruthy();
  expect(panel.getByLabelText("Its place").textContent).toBe("place 1 of 4 · ahead of 3 · clearly of 1");
  // A bar per configuration of the whole, the best first; the part marked; those judged say how they stand against it.
  const bars = within(panel.getByRole("list", { name: "The configurations of the whole, by score" })).getAllByRole("listitem");
  expect(bars.map((bar) => bar.textContent)).toEqual(["B10.750◀ this one", "A10.730about equal", "B00.710clearly behind", "A00.700"]);
  expect(panel.getByText(/^Clearly ahead or behind is said of the nearest configurations/)).toBeTruthy();
  const nearest = within(panel.getByLabelText("The nearest of the rest")).getAllByRole("button");
  expect(nearest.map((near) => near.textContent)).toEqual([
    "B0optimizer: optimizer.kwargs.lr apartB1 better by 0.040 ±0.002, past the 0.005 its noise allows",
    "A1fine_tuned_model: frozen apartabout equal: 0.020 ±0.002 apart, within the 0.005 its noise allows",
  ]);
  expect(within(panel.getByLabelText("What else may explain it")).getAllByRole("listitem").map((item) => item.textContent))
    .toEqual(["their runs are of different code (more than one commit)"]);
  expect(panel.getByLabelText("What it changed from the file").textContent).toBe(
    "What it changed from the fileoptimizer: optimizer.kwargs.lrthe file1e-3 [session: configs/attn.yaml]this one3e-4 [vary: missions/sweep.yaml]");

  // No verdict is made of a part against its whole; the ring lights the part, the rest faint.
  expect(screen.queryByRole("region", { name: "The verdict of the sides" })).toBeNull();
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  expect(ring.getByRole("button", { name: /^B1 / }).getAttribute("opacity")).toBe("1");
  expect(ring.getByRole("button", { name: /^A0 / }).getAttribute("opacity")).toBe("0.18");
  expect(within(ring.getByRole("button", { name: /^B1 / })).getByLabelText("Of tuned")).toBeTruthy();

  // A bar clicked selects its configuration on the ring.
  fireEvent.click(within(bars[2]!).getByRole("button"));
  await waitFor(() => expect(ring.getByRole("button", { name: /^B0 / }).getAttribute("aria-pressed")).toBe("true"));
});

test("a part of a whole that is no session file says nothing of a file; the whole in focus reads the same part", async () => {
  const answer = partAnswer();
  const read = answer.against[1]!;
  renderComparisons(PART, () => ({
    ...answer, baseline: 1, against: [{ ...read, related: { ...read.related, kind: "holds" }, within: { ...read.within!, changed: null } }, null],
  }), { overview: overviewOfFiles });

  const panel = within(await screen.findByRole("region", { name: "Where it sits" }));
  expect(panel.getByLabelText("Which is read against which").textContent).toBe("attn against tuned (baseline)");
  expect(panel.getByLabelText("How they are related").textContent).toBe("tuned is part of attn: read against the rest of it.");
  expect(panel.getByText("B1 and the 3 others of attn · val/acc")).toBeTruthy();
  expect(panel.queryByLabelText("What it changed from the file")).toBeNull();
});

// -- before and after ---------------------------------------------------------------------------

const bucket = (start: number, value: number) => ({
  start, count: 1, nonfinite: 0, mean: value, low: value, low_iteration: start, high: value, high_iteration: start,
  first_value: value, first_value_iteration: start, last_value: value, last_value_iteration: start,
});

/** The curves of A1's runs (the base, to 1950) and B1's (the fine-tune, counting from 0 again). */
const RELAY_CURVES = {
  reset: true, lines: [], bands: [], notes: [], cursor: "c1",
  curves: {
    quantity: "val/acc", bucket_width: 1, first_iteration: null, last_iteration: null, cursor: "c1", notes: [], bands: [],
    lines: [
      { session_id: `${FIRST}/c1/000`, group: "G1", values: 2, nonfinite: 0, removed: [], buckets: [bucket(0, 0.4), bucket(1950, 0.73)] },
      { session_id: `${SECOND}/c3/000`, group: "G2", values: 2, nonfinite: 0, removed: [], buckets: [bucket(0, 0.72), bucket(500, 0.75)] },
    ],
  },
};

/** B1 (the second launch's, trained from the first's checkpoints) against A1. */
function stageAnswer(): Sides {
  return sidesAnswer({
    sides: [sideOf("base", FIRST, [0], 0, { picks: [pick(`launch:${FIRST}`, "launch")] }), sideOf("tuned", SECOND, [1], 1, { picks: [pick(`launch:${SECOND}`, "launch")] })],
    cells: [cellOf(1, FIRST, 0.73), cellOf(3, SECOND, 0.75)],
    against: [null, against("pair", {
      related: { kind: "stage", common: [], shared: [], stages: [{ relation: "trained_from", source: `launch:${SECOND}`, target: `launch:${FIRST}`, forward: true }] },
      verdict: verdict(0.02, 1, ["carries_earlier"]), apart: [1],
    })],
  });
}

const STAGE = comparisonsPath({
  sides: [{ name: "base", targets: [`experiment:${FIRST}/c1/000`] }, { name: "tuned", targets: [`experiment:${SECOND}/c3/000`] }], lens: "overview",
});

/** The test overview, B1 saying (or not) the checkpoint of the first launch it was trained from. */
function overviewTrainedFrom(iteration: number | null | undefined) {
  if (iteration === undefined) return OVERVIEW;
  const source = { launch: FIRST, experiment: `experiment:${FIRST}/probes/lr/000`, iteration, checkpoint: String(iteration) };
  return { ...OVERVIEW, facts: OVERVIEW.facts.map((fact, index) => (index === 1
    ? { ...fact, values: fact.values.map((value, at) => (at === 3 ? { ...value, value: "/scratch/checkpoints/1000", source } : value)) } : fact)) };
}

const curvesAnswer = (url: URL) => (url.pathname === "/api/v1/presentation/curves" ? json(RELAY_CURVES) : undefined);

test("one trained from the other is shown before and after: both courses on one chart, the later starting where it was trained from; what they came to; the verdict beside the ring", async () => {
  const { asked } = renderComparisons(STAGE, () => stageAnswer(), { overview: () => overviewTrainedFrom(1000), answer: curvesAnswer });

  const panel = within(await screen.findByRole("region", { name: "Before and after" }));
  expect(panel.getByLabelText("Where the later one starts").textContent).toBe("tuned was trained from base at iteration 1000: its curve starts there");
  expect(await panel.findByRole("figure", { name: "val/acc of base then tuned" })).toBeTruthy();
  expect(panel.getByLabelText("What the two came to").textContent).toBe("after 0.750 · before 0.730 · +0.020 past the noise");
  expect(panel.getByLabelText("What its score carries").textContent)
    .toBe("tuned was trained from base's checkpoints: its score carries that training too, it is not tuned's alone.");
  // The curves asked are of both courses' runs.
  const curves = asked.find((url) => url.pathname === "/api/v1/presentation/curves" && url.searchParams.getAll("mission").length === 2)!.searchParams;
  expect([curves.get("quantity"), curves.getAll("mission")]).toEqual(["val/acc", [FIRST, SECOND]]);
  expect(curves.getAll("include")).toEqual([`${FIRST}/c1/000`, `${FIRST}/c1/000/session_*`, `${FIRST}/c1/001`, `${FIRST}/c1/001/session_*`,
    `${SECOND}/c3/000`, `${SECOND}/c3/000/session_*`, `${SECOND}/c3/001`, `${SECOND}/c3/001/session_*`]);
  // The verdict and the ring stay, as with runs.
  const reading = within(screen.getByRole("region", { name: "The verdict of the sides" }));
  expect(reading.getByLabelText("How they are related").textContent).toBe("tuned was trained from base. They differ in fine_tuned_model: frozen alone.");
  expect(reading.getByLabelText("The verdict between them").textContent).toBe("B1 better by 0.020 ±0.002, past the 0.005 its noise allows");
  expect(within(screen.getByRole("img", { name: "Configurations on the mission ring" })).getByLabelText("Pair A1 – B1")).toBeTruthy();
});

test("before and after with the baseline the later one, and no checkpoint said: the later course is put after the earlier one's last point, and that is said", async () => {
  const answer = stageAnswer();
  const read = answer.against[1]!;
  renderComparisons(STAGE, () => ({
    ...answer, baseline: 1,
    against: [{ ...read, related: { ...read.related, stages: [{ ...read.related.stages[0]!, forward: false }] }, verdict: verdict(-0.02, 1) }, null],
  }), { overview: () => overviewTrainedFrom(undefined), answer: curvesAnswer });

  const panel = within(await screen.findByRole("region", { name: "Before and after" }));
  expect(panel.getByLabelText("Where the later one starts").textContent)
    .toBe("tuned was trained from base: where it started is not known here, its curve is drawn after base's last point");
  expect(panel.getByLabelText("What the two came to").textContent).toBe("after 0.750 · before 0.730 · +0.020 past the noise");
  expect(panel.queryByLabelText("What its score carries")).toBeNull();
});

// -- not two alternatives -----------------------------------------------------------------------

const PROBES = "probe-20261210T090000Z-000000000003";

/** An analysis launch against the training launch it analyses. */
function analysisAnswer(reading = "not_alternatives"): Sides {
  return sidesAnswer({
    sides: [
      sideOf("sweep", FIRST, [0, 1], 1, { picks: [pick(`launch:${FIRST}`, "launch")] }),
      sideOf("probes", PROBES, [], null, { picks: [pick(`launch:${PROBES}`, "launch")], runs: "analysis", experiments: [`experiment:${PROBES}/eval/000`], unplaced: [`experiment:${PROBES}/eval/000`] }),
    ],
    cells: [cellOf(0, FIRST, 0.7), cellOf(1, FIRST, 0.73)],
    against: [null, against(reading, {
      related: { kind: "stage", common: [], shared: [], stages: [{ relation: "analyses", source: `launch:${PROBES}`, target: `launch:${FIRST}`, forward: true }] },
      reason: "an analysis is about the training it analyses, not an alternative to it: score the training's runs by what the analysis recorded",
    })],
  });
}

const ANALYSIS = comparisonsPath({ mission: [FIRST, PROBES], lens: "overview" });

test("an analysis against the training it analyses is not compared: the two as joined, why, and what does compare", async () => {
  const { router } = renderComparisons(ANALYSIS, (asked) => {
    const names = asked.side.map((side) => side.slice(0, side.indexOf("=")));
    const answer = analysisAnswer();
    return { ...answer, sides: answer.sides.map((side, index) => ({ ...side, name: names[index] ?? side.name })) };
  });

  const panel = within(await screen.findByRole("region", { name: "Not two alternatives" }));
  expect(panel.getByLabelText("How they are joined").textContent).toBe(`${PROBES}──analyses──▶#1`);
  expect(panel.getByLabelText("Why there is no verdict").textContent)
    .toBe("An analysis is about the training it analyses, not an alternative to it: score the training's runs by what the analysis recorded.");
  // No verdict is faked; the ring and the configuration selected stay.
  expect(screen.queryByRole("region", { name: "The verdict of the sides" })).toBeNull();
  expect(screen.getByRole("img", { name: "Configurations on the mission ring" })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByRole("button", { name: "Fold this panel" })).toBeTruthy();

  // The analysis against another: the reader is brought to the page's pickers.
  fireEvent.click(panel.getByRole("button", { name: "Compare this analysis with…" }));
  expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Launches" }));

  // The training's runs alone, to score by what the analysis recorded: that side said in the address, overviewed.
  fireEvent.click(panel.getByRole("link", { name: "Score #1's runs by what this analysis recorded" }));
  await waitFor(() => expect(router.state.location.search).toEqual({
    mission: [], run: [], metric: [], seed_groups: true, lens: "overview", sides: [{ name: FIRST, targets: [`launch:${FIRST}`] }],
  }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Not two alternatives" })).toBeNull());
});

test("two analyses are not alternatives either: said as they are related, with no training to score", async () => {
  const answer = analysisAnswer("analyses");
  renderComparisons(comparisonsPath({ sides: [{ name: "probes", targets: [`launch:${PROBES}`] }, { name: "more", targets: ["tag:more"] }], lens: "overview" }), () => ({
    ...answer, sides: [{ ...answer.sides[1]!, name: "probes" }, { ...answer.sides[1]!, name: "more" }],
    against: [null, { ...answer.against[1]!, related: { kind: "apart", common: [], stages: [], shared: [] }, reason: "both are analyses: what each recorded is not one outcome to compare" }],
  }));

  const panel = within(await screen.findByRole("region", { name: "Not two alternatives" }));
  expect(panel.getByLabelText("How they are joined").textContent).toBe(`more────${PROBES}`);
  expect(panel.getByLabelText("How they are related").textContent).toBe(`nothing in this checkout joins more and ${PROBES}.`);
  expect(panel.getByLabelText("Why there is no verdict").textContent).toBe("Both are analyses: what each recorded is not one outcome to compare.");
  expect(panel.queryByRole("link")).toBeNull();
  expect(panel.getByRole("button", { name: "Compare this analysis with…" })).toBeTruthy();
});
