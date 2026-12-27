import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { drawnHeightIn } from "../../ui/figures";
import type { Mission } from "../missions/draft";
import { latestOfEach, picksOf } from "./checkpointSelection";
import { analysisPrepared, LAUNCH_DEFAULTS, launchBoxAnswer } from "./analysisBoxForTests";
import { withSettings } from "./listedForTests";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const SOURCE = "train-20261129T090000Z-0123456789ab";
const ANALYSIS = "configs/analysis.yaml";

function checkpoint(iteration: number | null): Model<"CheckpointView"> {
  return { path: `/runs/iteration_${String(iteration)}`, iteration, total_iterations: 4, created_at: null };
}

const LISTED: Model<"MissionCheckpointsView"> = {
  warnings: [],
  mission: SOURCE,
  where: "on cluster (read-only)",
  experiments: [
    withSettings({ experiment: "cpu/seeds/000", variant: [], checkpoints: [checkpoint(2), checkpoint(4)] }),
    withSettings({ experiment: "cpu/seeds/001", variant: [], checkpoints: [checkpoint(null)] }),
    withSettings({ experiment: "cpu/seeds/002", variant: [], checkpoints: [] }),
  ],
};

test("picks become each experiment's iterations, in order; the latest of each is the newest it has", () => {
  expect(picksOf(new Set(["4@cpu/seeds/000", "2@cpu/seeds/000", "2@a@b"]))).toEqual({ "cpu/seeds/000": [2, 4], "a@b": [2] });
  expect([...latestOfEach(LISTED)]).toEqual(["4@cpu/seeds/000"]);
});

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  // No campaign unless the test answers otherwise.
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META)
    : answer(url, sent) ?? (url.pathname === "/api/v1/campaigns" ? json([]) : undefined)));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return bridge;
}

const DRAFT: Mission = {
  format_version: 1,
  name: "analysis",
  project_file: "naavik-project.yaml",
  base: { config_file: ANALYSIS },
  jobs: { analysis: { recipes: [{ name: "at-2", from_mission: { id: SOURCE, experiments: ["cpu/seeds/000"], checkpoint: [2] } }] } },
};

test("an analysis of selected checkpoints opens in the builder, each experiment naming what it analyses", async () => {
  const picks = encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }));
  const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}`, (url, sent) => {
    if (url.pathname === "/api/v1/mission-draft/analysis") return json(DRAFT);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") {
      const mission = (sent.body as { mission: Mission }).mission;
      const analysed = JSON.stringify(mission).includes("from_mission");
      return json({
        warnings: [],
        experiments: analysed
          ? [{ name: "analysis/at-2/000", group: "analysis", experiment: "at-2", variant: [], config_file: null,
               source: { mission: SOURCE, experiment: "cpu/seeds/000", iteration: 2, checkpoint: "/runs/iteration_2" } }]
          : [],
        problems: [],
      });
    }
    return undefined;
  });
  const analysed = await screen.findByLabelText("Checkpoints analysed");
  expect(within(analysed).getByText(SOURCE)).toBeTruthy();
  expect(within(analysed).getByText(/cpu\/seeds\/000 · checkpoint 2/)).toBeTruthy();
  const table = await screen.findByRole("table", { name: "Experiments" });
  expect(await within(table).findByText("cpu/seeds/000 @ 2")).toBeTruthy();
  const asked = bridge.sent.find((item) => item.url.pathname === "/api/v1/mission-draft/analysis");
  expect(asked?.body).toEqual({ session_file: ANALYSIS, mission: SOURCE, picks: { "cpu/seeds/000": [2] } });

  fireEvent.click(within(analysed).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByLabelText("Checkpoints analysed")).toBeNull());
  await waitFor(() => {
    const last = bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").at(-1);
    expect(JSON.stringify(last?.body)).not.toContain("from_mission");
  }, { timeout: 3000 });
});

test("selected checkpoints that cannot be read are said, not guessed", async () => {
  for (const picks of ["nope", encodeURIComponent('{"cpu/seeds/000":[1.5]}'), encodeURIComponent("{}")]) {
    const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}`, () => undefined);
    expect(await screen.findByText("Could not read the selected checkpoints")).toBeTruthy();
    expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/mission-draft/analysis")).toBe(false);
    cleanup();
  }
});

function renderAnalysis(host: string, listed: string[]) {
  const picks = encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }));
  return renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}&host=${host}`, (url) => {
    if (url.pathname === "/api/v1/mission-draft/analysis") return json(DRAFT);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") {
      return json({ warnings: [], items: listed.map((name) => ({ name, transport: "local", scheduler: "host", problem: null })) });
    }
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  });
}

function previewedFor(bridge: ReturnType<typeof renderAt>): (string | null | undefined)[] {
  return bridge.sent
    .filter((item) => item.url.pathname === "/api/v1/mission-files/preview")
    .map((item) => (item.body as { host?: string | null }).host);
}

test("an analysis is previewed first for the host its mission was launched with, and can be changed", async () => {
  const bridge = renderAnalysis("cluster", ["workstation", "cluster"]);
  const select = await screen.findByRole("combobox", { name: "Preview host" });
  await waitFor(() => expect(select).toHaveProperty("value", "cluster"));
  await waitFor(() => expect(previewedFor(bridge).at(-1)).toBe("cluster"), { timeout: 3000 });
  fireEvent.click(select);
  // The dropdown is still opening (hidden) when it is clicked.
  fireEvent.click(await screen.findByRole("option", { name: "workstation", hidden: true }));
  await waitFor(() => expect(previewedFor(bridge).at(-1)).toBe("workstation"), { timeout: 3000 });
});

test("a preview host the hosts file no longer lists is said, and the default host used", async () => {
  const bridge = renderAnalysis("gone", ["cluster"]);
  expect(await screen.findByText(/which the hosts file no longer lists/)).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Preview host" })).toHaveProperty("value", "");
  await waitFor(() => expect(previewedFor(bridge).length).toBeGreaterThan(0), { timeout: 3000 });
  expect(previewedFor(bridge).every((host) => host === null || host === undefined)).toBe(true);
});

function sourceStatus(active = false) {
  return {
    warnings: [],
    mission: { mission: SOURCE, created: null, host: null, launched_with_host: null, batch_dir: null, description: null,
               experiment_count: 3, status: "completed", error: null, origin: "local", submitted_from: null, now: null,
               problem: null, attempts: [], active },
    host: { transport: "local", name: "this-machine" },
    problem: null,
    experiments: [],
    steps: [],
  };
}

const SWEEP: Model<"MissionCheckpointsView"> = {
  warnings: [],
  mission: SOURCE,
  where: "here",
  experiments: [
    withSettings({ experiment: "lr1/s1", variant: [{ address: { path: ["lr"] }, value: 1 }, { address: { path: ["seed"] }, value: 1 }], checkpoints: [checkpoint(2), checkpoint(4)] }),
    withSettings({ experiment: "lr1/s2", variant: [{ address: { path: ["lr"] }, value: 1 }, { address: { path: ["seed"] }, value: 2 }], checkpoints: [checkpoint(2)] }),
    withSettings({ experiment: "lr2/s1", variant: [{ address: { path: ["lr"] }, value: 2 }, { address: { path: ["seed"] }, value: 1 }], checkpoints: [checkpoint(4), checkpoint(null)] }),
  ],
};

const NO_ANALYSES = { items: [], next_cursor: null, unreachable_hosts: [], warnings: [] };

const answerNone = (url: URL) => (url.pathname === "/api/v1/missions" ? json(NO_ANALYSES) : undefined);

/** The launch's pages answered: `analyses` first, then its status, checkpoints, files, hosts and checks. */
function answering(analyses: (url: URL, sent: Sent) => Response | undefined, active = false) {
  return (url: URL, sent: Sent) => {
    const answered = analyses(url, sent);
    if (answered) return answered;
    if (url.pathname === `/api/v1/missions/${SOURCE}`) return json(sourceStatus(active));
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`) return json(SWEEP);
    if (url.pathname.startsWith("/api/v1/configs/") || url.pathname.startsWith("/api/v1/launch-defaults/")
      || url.pathname === "/api/v1/session-edits/launch-check" || url.pathname === "/api/v1/operations/launch/prepare") {
      return launchBoxAnswer(url);
    }
    if (url.pathname === "/api/v1/configs") {
      return json([{ path: "configs/train.yaml", problem: null, session_type: "training" }, { path: ANALYSIS, problem: null, session_type: "analysis" }]);
    }
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname.startsWith("/api/v1/mission-draft/")) return json(DRAFT);
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  };
}

/** The tree of the launch's runs, once listed. */
const runsTree = () => screen.findByRole("tree", { name: `The runs of ${SOURCE}` });

/** The launch's page, its checkpoints listed on its run tree. */
async function listedTree(analyses: (url: URL) => Response | undefined = answerNone, active = false) {
  const { router, sent } = renderWithRouter(`/launches/${SOURCE}`, answering(analyses, active));
  return { router, sent, tree: await runsTree() };
}

/** The results page of the analysis `ANALYSIS` on the launch's checkpoints, every analysed checkpoint
 * picked on its tree (`pick` false: none). */
async function resultsPage(analyses: (url: URL, sent: Sent) => Response | undefined, { pick = true } = {}) {
  const shown = renderWithRouter(`/launches/${SOURCE}/analysis/results?file=${encodeURIComponent(ANALYSIS)}`, answering(analyses));
  if (pick) fireEvent.click(await screen.findByRole("button", { name: "Select all analysed" }));
  return shown;
}

const card = () => screen.getByRole("region", { name: "New analysis" });
/** The new analysis's part of the launch page, once the repository's session files are listed. */
const shownCard = () => screen.findByRole("region", { name: "New analysis" });

function renderWithRouter(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url, sent)));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, asked: bridge.asked, sent: bridge.sent };
}

const box = (name: string) => screen.getByRole("checkbox", { name });
const checked = (name: string) => box(name).getAttribute("aria-checked") === "true";

test("a launch's checkpoints are the tree of its runs, a dot per checkpoint, selected one by one", async () => {
  const { tree } = await listedTree();
  expect(within(tree).getAllByRole("treeitem").map((node) => node.getAttribute("aria-label"))).toEqual([
    `${SOURCE}, 3 runs`, "lr 1, 2 runs", "seed 1 (lr1/s1)", "seed 2 (lr1/s2)", "lr 2, 1 run", "seed 1 (lr2/s1)",   // every run in the seed column
  ]);
  expect(screen.getByText(/1 checkpoint without an iteration cannot be placed/)).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Select lr2/s1 at 2" })).toBeNull();          // it saved none at 2

  fireEvent.click(box("Select lr1/s1 at 2"));
  fireEvent.click(box("Select lr1/s2 at 2"));
  expect([checked("Select lr1/s1 at 2"), checked("Select lr1/s2 at 2"), checked("Select lr1/s1 at 4")]).toEqual([true, true, false]);
  expect(within(tree).getByRole("treeitem", { name: "lr 1, 2 runs, 2 selected" })).toBeTruthy();
  fireEvent.click(box("Select lr1/s1 at 2"));                                                    // selected: deselected
  expect(checked("Select lr1/s1 at 2")).toBe(false);
  expect(within(card()).getByRole("button", { name: "Analyse selected checkpoints (1)" })).toBeTruthy();
});

test("a focused branch is where the latest of each and the rule select, until every run is chosen again", async () => {
  const { tree } = await listedTree();
  fireEvent.click(within(tree).getByRole("treeitem", { name: "lr 1, 2 runs" }));
  expect(within(screen.getByLabelText("Focused branch")).getByText("lr 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Select the latest of each of its 2 runs" }));
  expect(within(card()).getByRole("button", { name: "Analyse selected checkpoints (2)" })).toBeTruthy();      // lr1/s1 at 4, lr1/s2 at 2
  fireEvent.click(screen.getByRole("button", { name: "Select by rule" }));
  const rule = await screen.findByRole("group", { name: "Select by rule" });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 1 checkpoint in 1 experiment");
  fireEvent.click(screen.getByRole("button", { name: "Select in every run" }));
  expect(screen.queryByLabelText("Focused branch")).toBeNull();
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 2 checkpoints in 2 experiments");
  fireEvent.click(screen.getByRole("button", { name: "Select the latest of each" }));
  expect(within(card()).getByRole("button", { name: "Analyse selected checkpoints (3)" })).toBeTruthy();
});

test("the checkpoints selected are analysed in a launch of the session file's own mission, each experiment's iterations chosen", async () => {
  const { router, sent } = await listedTree();
  fireEvent.click(box("Select lr1/s1 at 4"));
  fireEvent.click(box("Select lr2/s1 at 4"));
  fireEvent.click(box("Select lr1/s2 at 2"));
  expect((screen.getByRole("combobox", { name: "Analysis session file" }) as HTMLInputElement).value).toBe(ANALYSIS);    // not the training file
  const { title, asked } = await analysisPrepared(await within(card()).findByRole("button", { name: "Analyse selected checkpoints (3)" }), sent);
  expect(title).toBe(`Analyse 3 selected checkpoints of ${SOURCE}`);
  // The session file launched by itself (no mission file made), what it analyses among the launch's choices.
  expect(asked).toMatchObject({
    edit: { base_file: ANALYSIS, overrides: [] },
    analysed: { mission: SOURCE, picks: { "lr1/s1": [4], "lr1/s2": [2], "lr2/s1": [4] } },
  });
  expect(asked).not.toHaveProperty("mission_file");
  expect(router.state.location.pathname).toBe(`/launches/${SOURCE}`);         // no builder opened
});

test("checkpoints are selected by a rule: what it matches is said, and selecting replaces the selection", async () => {
  const { sent } = await listedTree();
  fireEvent.click(box("Select lr1/s2 at 2"));
  fireEvent.click(screen.getByRole("button", { name: "Select by rule" }));
  const rule = await screen.findByRole("group", { name: "Select by rule" });
  expect(within(rule).getByText("give at least one part of the rule")).toBeTruthy();
  expect(within(rule).getByRole("button", { name: "Select matching" })).toHaveProperty("disabled", true);

  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 2 checkpoints in 2 experiments");
  fireEvent.click(within(rule).getByRole("button", { name: "Select matching" }));
  expect([checked("Select lr1/s1 at 4"), checked("Select lr2/s1 at 4"), checked("Select lr1/s2 at 2")]).toEqual([true, true, false]);

  const { asked } = await analysisPrepared(await within(card()).findByRole("button", { name: "Analyse selected checkpoints (2)" }), sent);
  expect(asked).toMatchObject({ analysed: { mission: SOURCE, picks: { "lr1/s1": [4], "lr2/s1": [4] } } });
});

test("a rule that can match nothing says why, and one that matches nothing selects nothing", async () => {
  await listedTree();
  fireEvent.click(screen.getByRole("button", { name: "Select by rule" }));
  const rule = await screen.findByRole("group", { name: "Select by rule" });
  fireEvent.change(within(rule).getByLabelText("From iteration"), { target: { value: "4" } });
  fireEvent.change(within(rule).getByLabelText("To iteration"), { target: { value: "2" } });
  expect(within(rule).getByText("at_least is more than at_most, so nothing can match")).toBeTruthy();
  fireEvent.change(within(rule).getByLabelText("To iteration"), { target: { value: "" } });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "3" } });
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 0 checkpoints in 0 experiments");
  expect(within(rule).getByRole("button", { name: "Select matching" })).toHaveProperty("disabled", true);
});

function analysisSession(id: string, experiment: string, iteration: number, acc: number, loss: number): Model<"SummaryView">["sessions"][number] {
  const metric = (tag: string, value: number) => ({
    tag, last: value, last_step: 1, best: value, best_step: 1, mean_last_n: null, points: 1, rewritten: 0, nonfinite: 0, duration_s: 1,
  });
  return {
    session_id: id, group: null, hyperparameters: {}, metrics: { acc: metric("acc", acc), loss: metric("loss", loss) },
    record: {
      session_dir: `/repo/hpc-results/eval-1/tasks/${id}`, task: id, variant: {}, extensions: 0, writers: [], attempts: [], rewritten: {},
      problems: [], code: null, config_file: ANALYSIS, note: null,
      source: { mission: SOURCE, experiment, iteration, checkpoint: `/runs/${experiment}/${iteration}` },
    },
  };
}

const ANALYSED: Model<"SummaryView"> = {
  metrics: [{ tag: "acc", direction: null }, { tag: "loss", direction: null }], last_n: null, fields: ["last", "best"],
  columns: [], groups: null, seed_keys: [], shared: {}, unknown_config_sessions: [], ignored_keys: [], sort: null, problems: [],
  not_here: [], tensorboard_command: null,
  sources: [{ mission: "eval-1", path: "/repo/hpc-results/eval-1", fetched: true, host: null, fetched_at: null }],
  sessions: [analysisSession("eval/test/000", "lr1/s1", 4, 0.71, 0.3), analysisSession("eval/test/001", "lr2/s1", 4, 0.64, 0.5)],
};

function answerAnalyses(asked: URL[], summary = ANALYSED) {
  return (url: URL) => {
    if (url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true") return json(NO_ANALYSES);
    if (url.pathname === "/api/v1/missions") {
      asked.push(url);
      return json({ ...NO_ANALYSES, items: [{ mission: "eval-1" }] });
    }
    if (url.pathname === "/api/v1/comparisons/summary") {
      asked.push(url);
      return json(summary);
    }
    return undefined;
  };
}

/** How each quantity is combined over an analysis's batches: as its session file says. */
const COMBINED = { combine: "mean", combine_source: "config", combines: ["mean", "sum", "min", "max", "last", "concat"], sample_axis: null,
  batches: 3, session_file: ANALYSIS };

const MEASURED: Model<"AnalysisQuantitiesView"> = {
  analysis: ANALYSIS, launches: ["eval-1"], notes: [],
  quantities: [
    { name: "acc", kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean", "sum", "min", "max", "last"], weight: "n", weighs: [], analyses: 3, axes: [], ...COMBINED },
    { name: "n", kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean", "sum", "min", "max", "last"], weight: null, weighs: ["acc"], analyses: 3, axes: [], ...COMBINED },
    { name: "norm", kind: "family", axis: "layer", entries: ["fc1", "fc2"], role: "sample", fields: ["mean", "sum", "min", "max", "last"], weight: null, weighs: [], analyses: 3,
      axes: [{ name: "layer", labels: ["fc1", "fc2"] }], ...COMBINED },
  ],
  runs: [{ launch: SOURCE, experiment: "lr1/s1", settings: { lr: 1, seed: 1 }, checkpoints: [2, 4], analysed_with: [{ settings: {}, checkpoints: [2, 4] }], total_iterations: null },
    { launch: SOURCE, experiment: "lr2/s1", settings: { lr: 2, seed: 1 }, checkpoints: [4], analysed_with: [{ settings: {}, checkpoints: [4] }], total_iterations: null }],
  settings: [{ name: "lr", of: "training", values: [1, 2], seed: false }],
};

function resultCell(experiment: string, checkpoint: number, value: number, more: Partial<Model<"AnalysisCellView">> = {}): Model<"AnalysisCellView"> {
  const session = `eval/test/00${experiment === "lr1/s1" ? (checkpoint === 2 ? 2 : 0) : 1}`;
  return {
    analysis: ANALYSIS, settings: {}, launch: SOURCE, experiment, checkpoint, entry: null, session_id: session, repeats: 1, value, samples: 4,
    nonfinite: 0, missing_weight: 0, mean: value, deviation: null, low: value, high: value, file: ANALYSIS, analysis_launch: "eval-1",
    analysis_experiment: session, others: [], at: checkpoint, ...more,
  };
}

const VALUES: Model<"AnalysisValuesView"> = {
  quantity: "acc", field: "mean", role: "sample", repeats: "newest", axis: null, notes: [], along: "iteration",
  cells: [resultCell("lr1/s1", 2, 0.5), resultCell("lr1/s1", 4, 0.71), resultCell("lr2/s1", 4, 0.64, { repeats: 2, others: ["eval/test/009"] })],
};

type Quantities = Model<"AnalysisQuantitiesView">;
type Placed = Record<string, Model<"ChartPick">>;
const PLACE = "place along training";

/** What the core offers to chart of what was `measured` (as `chart_fields` does, for these few). */
function fieldsOf(measured: Quantities): Model<"ChartFieldsView"> {
  const axes = new Map(measured.quantities.flatMap((each) => each.axes.map((axis) => [axis.name, axis.labels] as const)));
  const field = (name: string, kind: string, of: string, more: Partial<Model<"ChartFieldView">> = {}) =>
    ({ name, kind, of, ordered: false, values: [], axes: [], fields: [], combine: null, ...more });
  return { fields: [
    field(PLACE, "coordinate", "place", { ordered: true }),
    ...measured.settings.filter((each) => !each.seed).map((each) => field(each.name, "coordinate", "setting", { ordered: true, values: each.values })),
    ...[...axes].map(([name, labels]) => field(name, "coordinate", "entries", { values: labels, axes: [name] })),
    ...measured.quantities.map((each) => field(each.name, "measure", each.axes.length ? "entries" : "value",
      { values: each.entries, axes: each.axes.map((axis) => axis.name), fields: each.fields, combine: each.combine })),
  ] };
}

/** A stand-in for the core's check (`check_chart`, tested in the core): the form by the coordinates and measures
 * placed; every field fits anywhere but deep with nothing up, which says why. */
function checkedChart({ fields, placed }: { fields: Model<"ChartFieldsView">; placed: Placed }): Model<"ChartCheckView"> {
  const slots = ["x", "y", "z", "colour"];
  const measures = slots.flatMap((slot) => (placed[slot]?.measure ? [placed[slot]!.measure!] : [])).map((each) => ({
    quantity: each.quantity, field: each.field ?? null, entry: each.entry ?? null, change: each.change ?? null, distance: each.distance ?? "l2",
    name: `${each.quantity}${each.entry ? `/${each.entry}` : ""}${each.change ? `: change from the ${each.change} checkpoint` : ""}`,
  }));
  const keep = ["x", "y", "z"].flatMap((slot) => (placed[slot]?.coordinate ? [placed[slot]!.coordinate!] : []));
  const up = ["x", "y", "z"].filter((slot) => placed[slot]?.measure).length;
  const form = measures.length === 0 ? null : keep.length === 0 ? (measures.length === 1 ? "spread" : "against")
    : keep.length === 1 ? (up === 2 ? "path" : "lines") : placed.colour?.measure ? "grid" : "surface";
  const offers = fields.fields.flatMap((field) => [false, ...(field.kind === "measure" && field.of === "entries" ? [true] : [])].flatMap((one) => slots.map((slot) => {
    const fits = slot !== "z" || placed.y !== undefined;
    return { field: field.name, one_value: one, slot, fits, reason: fits ? null : "rule 14: a third goes with something up" };
  })));
  return { complete: form !== null, form, measures, keep, reason: form ? null : "place a measure", offers };
}

/** The runs analysed, each its values of acc at its checkpoints. */
const RUN_VALUES: Record<string, { settings: Record<string, unknown>; at: Record<number, number> }> = {
  "lr=1, seed=1": { settings: { lr: 1, seed: 1 }, at: { 2: 0.5, 4: 0.71 } },
  "lr=2, seed=1": { settings: { lr: 2, seed: 1 }, at: { 4: 0.64 } },
};

/** A stand-in for the core's chart (`analysis_chart`) of what `body` asks: a series per run (one of every run when
 * lr is kept), a point per value of each coordinate kept; a measure acc's value there, any other's ten times it. */
function charted(body: { measures: Model<"ChartMeasureView">[]; keep: string[]; held?: Record<string, unknown>; bins?: number | null },
  measured: Quantities): Model<"AnalysisChartView"> {
  const { measures, keep, held = {}, bins = null } = body;
  const valuesOf = (name: string): unknown[] => (name === PLACE ? [2, 4] : measured.settings.find((each) => each.name === name)?.values
    ?? measured.quantities.flatMap((each) => each.axes).find((axis) => axis.name === name)?.labels ?? []);
  const at = (place: number | null) => (place ?? Number(held[PLACE] ?? 4));
  const point = (run: string, values: unknown[]) => {
    const place = keep.includes(PLACE) ? Number(values[keep.indexOf(PLACE)]) : null;
    const value = RUN_VALUES[run]!.at[at(place)];
    return { at: values, place, measures: measures.map((each) => {
      const mean = value === undefined ? null : each.quantity === "acc" ? value : value * 10;
      return { analyses: 1, mean, deviation: null, low: mean, high: mean };
    }) };
  };
  const combos = (names: string[]): unknown[][] => names.reduce<unknown[][]>((all, name) => all.flatMap((done) => valuesOf(name).map((value) => [...done, value])), [[]]);
  const runs = Object.keys(RUN_VALUES);
  const pointsOf = (run: string) => combos(keep).filter((values) => keep.every((name, index) => (name === PLACE ? RUN_VALUES[run]!.at[Number(values[index])] !== undefined
    : name in RUN_VALUES[run]!.settings ? RUN_VALUES[run]!.settings[name] === values[index] : true))).map((values) => point(run, values));
  const series = keep.includes("lr") ? [{ name: "every run", settings: {}, histogram: null, points: runs.flatMap(pointsOf) }]
    : runs.map((run) => ({ name: run, settings: RUN_VALUES[run]!.settings, histogram: bins ? { edges: [0.5, 0.6, 0.71], counts: [1, 1], nonfinite: 0 } : null, points: pointsOf(run) }));
  const others = measured.settings.filter((each) => !each.seed && !keep.includes(each.name) && each.name !== "lr");
  return {
    measures, keep, bins, along: "iteration", repeats: "newest", notes: ["a note of the chart"],
    coordinates: [
      ...keep.map((name) => ({ name, of: name === PLACE ? "place" : "setting", ordered: true, values: valuesOf(name), treatment: "kept", held: null })),
      ...(keep.includes(PLACE) ? [] : [{ name: PLACE, of: "place", ordered: true, values: [2, 4], treatment: keep.length ? "held" : "point", held: keep.length ? at(null) : null }]),
      ...others.map((each) => ({ name: each.name, of: "setting", ordered: true, values: each.values, treatment: each.name in held ? "held" : "series", held: held[each.name] ?? null })),
    ],
    series, ranges: measures.map(() => [0.5, 7.1]),
  };
}

/** The analysis routes' answers; each request asked is in `asked` (its address) and `sent` (its method and body).
 * `measured`: what the analyses measured (an answer: of the quantities route alone). */
function answerResults(asked: URL[], measured: Quantities | Response = MEASURED, sent: Sent[] = []) {
  const quantities = measured instanceof Response ? MEASURED : measured;
  return (url: URL, how?: Sent) => {
    if (url.pathname === "/api/v1/missions") {
      return json(url.searchParams.get("active") === "true" ? NO_ANALYSES : { ...NO_ANALYSES, items: [{ mission: "eval-1", created: null }] });
    }
    if (url.pathname === "/api/v1/presentation/chart-check") return json(checkedChart(how!.body as Parameters<typeof checkedChart>[0]));
    if (!url.pathname.startsWith("/api/v1/presentation/analysis/")) return undefined;
    asked.push(url);
    sent.push(how ?? { method: "GET", body: undefined });
    const route = url.pathname.slice("/api/v1/presentation/analysis/".length);
    if (route === "quantities") return measured instanceof Response ? measured : json(measured);
    if (route === "chart-fields") return json(fieldsOf(quantities));
    if (route === "chart") return json(charted(how!.body as Parameters<typeof charted>[0], quantities));
    if (route === "values") {
      const entry = url.searchParams.get("entry");
      return json(entry ? { ...VALUES, quantity: "norm", axis: "layer", cells: VALUES.cells.map((each) => ({ ...each, entry, value: each.value! * 10 })) } : VALUES);
    }
    return undefined;
  };
}

/** The body of the last request to `route` (one of the analysis routes). */
function lastBody(asked: URL[], sent: Sent[], route: string) {
  const at = asked.map((url) => url.pathname).lastIndexOf(`/api/v1/presentation/analysis/${route}`);
  return sent[at]!.body as Record<string, unknown> & { measures: Model<"ChartMeasureView">[]; keep: string[]; checkpoints: unknown[] };
}

/** The chart of `quantity` along training, shown as its table. */
async function numbers(quantity = "acc", entry?: string) {
  const names = ["iteration", "fraction of training"].map((along) => `${quantity}${entry ? `[${entry}]` : ""} vs ${along}`);
  const name = names.join(" or ");
  const [chart] = await screen.findAllByRole("region", { name: (label) => names.some((each) => label === each || label === `Overview: ${each}`) });
  if (!chart) throw new Error(`no chart of ${name}`);
  const table = within(chart).queryByRole("table", { name: `${quantity}: table` });
  if (table) return table;
  fireEvent.click(within(await within(chart).findByRole("radiogroup", { name: /: view$/ })).getByRole("radio", { name: "Table" }));
  return within(chart).findByRole("table", { name: `${quantity}: table` });
}

/** The option `name` of the select `box`, opened: among its own options (another select may list the same). */
async function optionOf(box: HTMLElement, name: string) {
  fireEvent.click(box);
  await waitFor(() => expect(box.getAttribute("aria-controls")).toBeTruthy());
  return within(document.getElementById(box.getAttribute("aria-controls")!)!).findByRole("option", { name, hidden: true });
}

/** A chart added by picking: each slot given the row it is put in from (`slot: row name`), and further chosen
 * there (`choose`: a select of a slot and the option picked). */
async function addChart(slots: Partial<Record<"x" | "y" | "z" | "colour", string>>, choose: [string, string][] = []) {
  const button = await screen.findByRole("button", { name: "Add chart" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));                       // once what can be charted is read
  fireEvent.click(button);
  const dialog = await screen.findByRole("dialog", { name: "Add chart" });
  await pickIn(dialog, slots, choose);
  const add = within(dialog).getByRole("button", { name: "Add" });
  await waitFor(() => expect(add).toHaveProperty("disabled", false));
  fireEvent.click(add);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add chart" })).toBeNull());
}

const SLOT_OF = { x: "x", y: "y", z: "z", colour: "color" } as const;

/** Rows put in slots of the picker `dialog`, then its slots' selects chosen. */
async function pickIn(dialog: HTMLElement, slots: Partial<Record<keyof typeof SLOT_OF, string>>, choose: [string, string][] = []) {
  for (const [slot, row] of Object.entries(slots) as [keyof typeof SLOT_OF, string][]) {
    fireEvent.click(await within(dialog).findByRole("button", { name: `Put ${row === PLACE ? "iteration" : row} in ${SLOT_OF[slot]}` }));
  }
  for (const [box, option] of choose) fireEvent.click(await optionOf(await within(dialog).findByRole("combobox", { name: box }), option));
}

test("a quantity's combine strategy is the quantity's: said on its chart, chosen there as an override, and removed", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  const chosen: unknown[] = [];
  let now = MEASURED;
  const overridden = { ...MEASURED, quantities: MEASURED.quantities.map((each) => (each.name === "acc" ? { ...each, combine: "max", combine_source: "override", weight: null } : each)) };
  await resultsPage((url, how) => {
    if (url.pathname === "/api/v1/presentation/analysis/combine") {
      chosen.push(how!.body);
      now = (how!.body as { present: boolean }).present ? overridden : MEASURED;
      return json({ items: [] });
    }
    return answerResults(asked, now, sent)(url, how);
  });
  const overview = await screen.findByRole("region", { name: "Overview: acc vs iteration" });
  await within(overview).findByRole("figure", { name: "acc vs iteration" });
  const control = within(overview).getByRole("group", { name: "acc: combine" });
  const strategy = () => within(control).getByRole("combobox", { name: "acc: combine over batches" }) as HTMLInputElement;
  expect([strategy().value, within(control).getByText("config").textContent]).toEqual(["mean", "config"]);     // as its session file says
  expect(lastBody(asked, sent, "chart").measures[0]!.field).toBeNull();                 // read by its strategy: the chart names no value
  fireEvent.click(await optionOf(strategy(), "max"));
  await waitFor(() => expect(chosen).toEqual([{ session_file: ANALYSIS, quantity: "acc", combine: "max", weight: null, sample_axis: null, present: true }]));
  await within(control).findByText("override");                                         // read again: the choice stands for the quantity
  expect(strategy().value).toBe("max");
  expect(within(control).queryByRole("combobox", { name: "acc: weight" })).toBeNull();  // a weight is a mean's
  fireEvent.click(within(control).getByRole("button", { name: "acc: remove override" }));
  await waitFor(() => expect(chosen[1]).toEqual({ session_file: ANALYSIS, quantity: "acc", combine: "none", weight: null, sample_axis: null, present: false }));
  await within(control).findByText("config");
});

test("a quantity with no combine has no chart across checkpoints: its place says so and offers the control", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  const none = { ...MEASURED, quantities: MEASURED.quantities.map((each) => (each.name === "acc" ? { ...each, combine: null, combine_source: null, weight: null } : each)) };
  await resultsPage(answerResults(asked, none, sent));
  const values = await screen.findByRole("tree", { name: "Recorded values" });
  expect(screen.queryByRole("region", { name: /^Overview: / })).toBeNull();                // opens on none without a value per run
  fireEvent.click(within(values).getByRole("treeitem", { name: "acc" }));
  const overview = await screen.findByRole("region", { name: "Overview: acc vs iteration" });
  expect(await within(overview).findByText("acc has no combine; a chart across checkpoints needs one value per run")).toBeTruthy();
  expect((within(overview).getByRole("combobox", { name: "acc: combine over batches" }) as HTMLInputElement).value).toBe("none");
  expect(within(overview).queryByRole("figure")).toBeNull();
  const charts = asked.map((url, index) => (url.pathname.endsWith("/analysis/chart") ? sent[index]!.body as { measures: { quantity: string }[] } : null));
  expect(charts.filter((body) => body?.measures.some((each) => each.quantity === "acc"))).toEqual([]);      // nothing assumed: not asked
});

/** A chart of acc's change from the checkpoint before, through training, as it is called. */
const MOVED = "Δacc (vs previous) vs iteration";
const rowsOf = (table: HTMLElement) => within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));

test("an analysis's results: a quantity through training and its numbers, a row per run", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  await resultsPage(answerResults(asked, MEASURED, sent));
  expect(await screen.findByRole("figure", { name: "acc vs iteration" })).toBeTruthy();     // opens as lines
  const table = await numbers();
  expect(within(table).getAllByRole("columnheader").map((each) => each.textContent)).toEqual(["run", "2", "4"]);
  expect(rowsOf(table)).toEqual([["lr=1", "0.5", "0.71"], ["lr=2", "—", "0.64(2)"]]);
  const measured = asked.find((url) => url.pathname.endsWith("/quantities"))!;
  expect([measured.searchParams.getAll("mission"), measured.searchParams.get("analysis"), measured.searchParams.get("seed_groups")]).toEqual([["eval-1"], ANALYSIS, "false"]);
  const chart = sent.map((each) => each.body as ReturnType<typeof lastBody> | undefined)         // the overview: acc up, training across
    .find((body) => body?.measures?.[0]?.quantity === "acc")!;
  expect([chart.measures.map((each) => each.quantity), chart.keep, chart.checkpoints.length]).toEqual([["acc"], [PLACE], 3]);
  expect(asked.find((url) => url.pathname.endsWith("/analysis/chart"))!.searchParams.get("analysis")).toBe(ANALYSIS);
  const offered = asked.find((url) => url.pathname.endsWith("/chart-fields"))!;                 // what can be charted: asked once
  expect([offered.searchParams.getAll("mission"), offered.searchParams.get("analysis")]).toEqual([["eval-1"], ANALYSIS]);
  expect((screen.getByRole("combobox", { name: "acc: weight" }) as HTMLInputElement).value).toBe("n");      // what weighs its mean, on its control
  expect(screen.getByText("of the training", { exact: false }).textContent).toContain("2 runs analysed");

  fireEvent.click(screen.getByRole("radio", { name: "higher" }));
  expect(rowsOf(table)).toEqual([["lr=1", "0.5 ★", "0.71 ★"], ["lr=2", "—", "0.64(2)"]]);
  fireEvent.click(within(table).getByRole("button", { name: "Sort by the values at 4" }));     // highest first
  fireEvent.click(within(table).getByRole("button", { name: "Sort by the values at 4" }));     // then lowest first
  expect(rowsOf(table).map((row) => row[0])).toEqual(["lr=2", "lr=1"]);
});

test("the overview: the tree of what was recorded, its first value charted, another clicked on it; folded away but never removed, as it was left", async () => {
  const asked: URL[] = [];
  const shown = await resultsPage(answerResults(asked));
  await screen.findByRole("region", { name: "Overview: acc vs iteration" });
  const values = () => screen.queryByRole("tree", { name: "Recorded values" });
  expect(within(values()!).getAllByRole("treeitem").map((each) => each.getAttribute("aria-label"))).toEqual(["eval-1", "acc", "n", "norm", "norm/fc1", "norm/fc2"]);
  expect(screen.getByText(/^No charts yet: Add chart/)).toBeTruthy();                             // the list starts empty
  fireEvent.click(within(values()!).getByRole("treeitem", { name: "norm/fc2" }));
  const norm = await screen.findByRole("region", { name: "Overview: norm[fc2] vs iteration" });
  expect(await within(norm).findByRole("figure", { name: "norm[fc2] vs iteration" })).toBeTruthy();
  const fold = screen.getByRole("button", { name: "Collapse recorded values" });
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(fold);
  expect([values(), screen.queryByRole("region", { name: /^Overview: / })]).toEqual([null, null]);
  // Left for the launch's Analyse page and come back to: as it was left.
  await shown.router.navigate({ to: "/launches/$launch/analysis", params: { launch: SOURCE } });
  await waitFor(() => expect(screen.queryByRole("region", { name: "Charts" })).toBeNull());
  shown.router.history.back();
  fireEvent.click(await screen.findByRole("button", { name: "Expand recorded values" }));
  expect(screen.getAllByRole("region", { name: /^Overview: / }).map((each) => each.getAttribute("aria-label")))
    .toEqual(["Overview: acc vs iteration", "Overview: norm[fc2] vs iteration"]);
});

test("the launch's own tree, nothing picked at first; the runs with an analysed checkpoint picked are shown", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  await resultsPage(answerResults(asked, MEASURED, sent), { pick: false });
  const count = () => screen.getByLabelText("How many selected").textContent;
  await waitFor(() => expect(count()).toBe("0 of 3 analysed checkpoints selected"));
  expect(screen.getByText(/^Select analysed checkpoints on the tree to chart their results/).getAttribute("role")).toBe("status");
  expect(screen.queryByRole("region", { name: "Charts" })).toBeNull();
  // lr1/s2 is the launch's, not analysed: its checkpoints are not drawn, a break on its row says them.
  expect(screen.queryByRole("img", { name: "lr1/s2 at 2" })).toBeNull();
  expect(screen.getByRole("img", { name: "lr1/s2: 1 checkpoint not analysed (iteration 2)" })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select lr2/s1 at 4" }));
  let table = await numbers();                                                                // at one checkpoint, opens as its table
  expect(rowsOf(table)).toEqual([["lr=2", "0.64(2)"]]);
  expect(count()).toBe("1 of 3 analysed checkpoints selected");
  // Only the analyses of the checkpoint picked are asked for: it is sent in the request's body.
  const values = asked.map((url) => url.pathname).lastIndexOf("/api/v1/presentation/analysis/values");
  expect(sent[values]).toEqual({ method: "POST", body: { checkpoints: [{ launch: SOURCE, experiment: "lr2/s1", iteration: 4, settings: {} }] } });
  expect(sent[asked.findIndex((url) => url.pathname.endsWith("/analysis/quantities"))]!.method).toBe("GET");   // every analysis, for the tree
  fireEvent.click(screen.getByRole("button", { name: "Select all analysed" }));
  expect(await screen.findByRole("figure", { name: "acc vs iteration" })).toBeTruthy();       // at several, as lines
  table = await numbers();
  await waitFor(() => expect(rowsOf(table)).toEqual([["lr=1", "0.5", "0.71"], ["lr=2", "—", "0.64(2)"]]));
  fireEvent.click(screen.getByRole("treeitem", { name: /^lr 1, / }));                            // a branch: the buttons act on it
  fireEvent.click(screen.getByRole("button", { name: "Clear selection in lr 1" }));
  await waitFor(() => expect(rowsOf(table)).toEqual([["lr=2", "0.64(2)"]]));
});

test("a quantity with entries: each run's entries through training, every run at one point, and one entry as numbers", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  await resultsPage(answerResults(asked, MEASURED, sent));
  await screen.findByRole("figure", { name: "acc vs iteration" });
  await addChart({ x: PLACE, y: "layer", colour: "norm[layer]" });                       // each run's entries: a grid each
  expect(await screen.findByRole("figure", { name: "norm vs iteration × layer: lr=1, seed=1" })).toBeTruthy();
  expect(screen.getByRole("figure", { name: "norm vs iteration × layer: lr=2, seed=1" })).toBeTruthy();
  expect(lastBody(asked, sent, "chart").keep).toEqual([PLACE, "layer"]);
  await addChart({ x: "layer", y: "lr", colour: "norm[layer]" });                         // every run at one point
  const atOne = await screen.findByRole("region", { name: "norm vs layer × lr" });
  expect(await within(atOne).findByRole("figure", { name: "norm vs layer × lr" })).toBeTruthy();
  fireEvent.click(await optionOf(within(atOne).getByRole("combobox", { name: "iteration" }), "= 2"));   // at the last at first
  await waitFor(() => expect(lastBody(asked, sent, "chart").held).toEqual({ [PLACE]: 2 }));
  expect(asked.some((url) => url.pathname.endsWith("/values") && url.searchParams.get("quantity") === "norm")).toBe(false);   // not every cell
  await addChart({ x: PLACE, y: "norm[layer=…]" }, [["y: entries", "fc2"]]);
  const table = await numbers("norm", "fc2");
  expect(rowsOf(table)).toEqual([["lr=1", "5", "7.1"], ["lr=2", "—", "6.4(2)"]]);
  expect(asked.find((url) => url.pathname.endsWith("/values") && url.searchParams.get("entry") === "fc2")).toBeTruthy();
});

test("charts: one keeps its own picks while the tree's change, duplicated, moved and removed", async () => {
  await resultsPage(answerResults([]));
  await addChart({ x: PLACE, y: "acc" });                                                      // a chart of the list's, beside the overview
  const accChart = () => screen.getAllByRole("region", { name: "acc vs iteration" });
  fireEvent.click(within(within(accChart()[0]!).getByRole("radiogroup", { name: /: view$/ })).getByRole("radio", { name: "Table" }));
  const table = await within(accChart()[0]!).findByRole("table", { name: "acc: table" });
  const charts = () => within(screen.getByRole("region", { name: "Charts" })).getAllByRole("region").map((chart) => chart.getAttribute("aria-label"))
    .filter((label) => !label!.startsWith("Overview: "));
  // The item of the menu just opened: not one of another chart's menu still closing.
  const menu = async (chart: HTMLElement, item: string) => {
    const more = within(chart).getByRole("button", { name: /^More for / });
    fireEvent.click(more);
    const dropdown = await waitFor(() => {
      const opened = more.getAttribute("aria-expanded") === "true" && document.getElementById(more.getAttribute("aria-controls") ?? "");
      if (!opened) throw new Error(`${more.getAttribute("aria-label")}: not open yet`);
      return opened;
    });
    fireEvent.click(await within(dropdown).findByRole("menuitem", { name: item, hidden: true }));
  };
  await menu(accChart()[0]!, "Freeze to this selection");
  fireEvent.click(screen.getByRole("treeitem", { name: /^lr 1, / }));                            // the tree: lr 1's picks cleared
  fireEvent.click(screen.getByRole("button", { name: "Clear selection in lr 1" }));
  expect(rowsOf(table)).toEqual([["lr=1", "0.5", "0.71"], ["lr=2", "—", "0.64(2)"]]);          // kept: both still
  expect(within(accChart()[0]!).getByText("frozen to 3 checkpoints of 2 runs; the tree's selection does not change it")).toBeTruthy();
  await menu(accChart()[0]!, "Duplicate");
  expect(charts()).toEqual(["acc vs iteration", "acc vs iteration"]);
  fireEvent.click(within(accChart()[1]!).getByRole("button", { name: "Follow selection" }));
  await waitFor(() => expect(rowsOf(within(accChart()[1]!).getByRole("table"))).toEqual([["lr=2", "0.64(2)"]]));
  await addChart({ x: PLACE, y: "layer", colour: "norm[layer]" });
  const norm = "norm vs iteration × layer";
  await waitFor(() => expect(charts()).toEqual(["acc vs iteration", "acc vs iteration", norm]));
  await menu(screen.getByRole("region", { name: norm }), "Move up");
  expect(charts()).toEqual(["acc vs iteration", norm, "acc vs iteration"]);
  fireEvent.click(within(screen.getByRole("region", { name: norm })).getByRole("button", { name: `Remove ${norm}` }));
  expect(charts()).toEqual(["acc vs iteration", "acc vs iteration"]);
});

test("charts in a grid: each resized by its corner, a span and a height at a time; a layout sizes them all", async () => {
  await resultsPage(answerResults([]));
  await addChart({ x: PLACE, y: "acc" });
  await addChart({ x: PLACE, y: "acc" }, [["y: transform", "Δ vs previous checkpoint"]]);
  const acc = () => screen.getByRole("region", { name: "acc vs iteration" });
  const moved = () => screen.getByRole("region", { name: MOVED });
  await waitFor(() => expect(moved()).toBeTruthy());
  const span = (chart: HTMLElement) => chart.style.gridColumn;
  const tall = (chart: HTMLElement) => drawnHeightIn(chart);
  expect([span(acc()), span(moved())]).toEqual(["span 6", "span 6"]);                         // the grid: two a row
  await within(acc()).findByRole("figure", { name: "acc vs iteration" });
  const handle = within(acc()).getByRole("button", { name: "Resize acc vs iteration" });
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect([span(acc()), span(moved())]).toEqual(["span 9", "span 6"]);                         // a step at a time; the other as it was
  const before = tall(acc())!;
  fireEvent.keyDown(handle, { key: "ArrowDown" });
  expect(tall(acc())).toBe(Math.floor(before / 40) * 40 + 40);                               // the next 40 px step
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(span(acc())).toBe("span 8");
  fireEvent.doubleClick(handle);                                                               // put back
  expect([span(acc()), tall(acc())]).toEqual(["span 6", before]);

  fireEvent.keyDown(handle, { key: "ArrowRight" });
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Layout" })).getByRole("radio", { name: "Compact" }));
  expect([span(acc()), span(moved()), tall(acc())]).toEqual(["span 4", "span 4", 240]);        // every chart, those resized too
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Layout" })).getByRole("radio", { name: "List" }));
  expect([span(acc()), span(moved()), tall(acc())]).toEqual(["span 12", "span 12", before]);

  const overview = screen.getByRole("region", { name: /^Overview: / });
  const overviewTall = tall(overview)!;
  fireEvent.keyDown(within(overview).getByRole("button", { name: "Resize acc vs iteration" }), { key: "ArrowRight" });
  fireEvent.keyDown(within(overview).getByRole("button", { name: "Resize acc vs iteration" }), { key: "ArrowUp" });
  expect([span(overview), tall(overview)]).toEqual(["span 12", Math.ceil(overviewTall / 40) * 40 - 40]);   // always the whole row; only taller or shorter
});

test("runs trained for different lengths are placed by share of training, the tree's dots and the charts alike", async () => {
  const asked: URL[] = [];
  const lengths = { ...MEASURED, runs: MEASURED.runs.map((run, index) => ({ ...run, total_iterations: [4, 8][index]! })) };
  const answer = answerResults(asked, lengths);
  // The launch's listing says the same lengths (lr1 4 iterations, lr2 8).
  const listed = { ...SWEEP, experiments: SWEEP.experiments.map((each) => ({ ...each,
    checkpoints: each.checkpoints.map((one) => ({ ...one, total_iterations: each.experiment.startsWith("lr2") ? 8 : 4 })) })) };
  await resultsPage((url, how) => {
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`) return json(listed);
    if (url.pathname.endsWith("/analysis/values") && url.searchParams.get("along") === "share") {
      asked.push(url);
      return json({ ...VALUES, along: "share", cells: VALUES.cells.map((each) => ({ ...each, at: each.checkpoint / (each.experiment === "lr1/s1" ? 4 : 8) })) });
    }
    return answer(url, how);
  });
  const table = await numbers();
  const headers = () => within(table).getAllByRole("columnheader").map((each) => each.textContent);
  expect(headers()).toEqual(["run", "50%", "100%"]);
  expect(rowsOf(table)).toEqual([["lr=1", "0.5", "0.71"], ["lr=2", "0.64(2)", "—"]]);
  expect(asked.find((url) => url.pathname.endsWith("/analysis/chart"))!.searchParams.get("along")).toBe("share");
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Place the checkpoints by" })).getByRole("radio", { name: "iteration" }));
  await waitFor(() => expect(headers()).toEqual(["run", "2", "4"]));
  expect(asked.at(-1)!.searchParams.get("along")).toBe("iteration");
});

test("runs of different lengths whose analyses do not record them are placed by iteration: share is offered, not chosen", async () => {
  const asked: URL[] = [];
  const answer = answerResults(asked);                                                         // the analyses: no length
  const listed = { ...SWEEP, experiments: SWEEP.experiments.map((each) => ({ ...each,
    checkpoints: each.checkpoints.map((one) => ({ ...one, total_iterations: each.experiment.startsWith("lr2") ? 8 : 4 })) })) };
  await resultsPage((url, how) => (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints` ? json(listed) : answer(url, how)));
  const table = await numbers();
  expect(within(table).getAllByRole("columnheader").map((each) => each.textContent)).toEqual(["run", "2", "4"]);
  const placing = asked.filter((url) => url.searchParams.has("along"));                         // the routes that place checkpoints
  expect([placing.length > 0, placing.every((url) => url.searchParams.get("along") === "iteration")]).toEqual([true, true]);
  const share = within(screen.getByRole("radiogroup", { name: "Place the checkpoints by" })).getByRole("radio", { name: "fraction of training" });
  expect([(share as HTMLInputElement).disabled, (screen.getByRole("radio", { name: "iteration" }) as HTMLInputElement).checked]).toEqual([true, true]);
  expect(screen.getByText("not by fraction of training: the analyses do not record how long their runs trained")).toBeTruthy();
});

test("a branch with no analysed checkpoint stays closed: said so, and neither a click, the keys nor Expand all opens it", async () => {
  // Seed 2's runs (lr1/s2 listed, lr3/s2 added) are analysed by none: the tree splits by seed first here.
  const unanalysed = (lr: number, seed: number) => withSettings({ experiment: `lr${lr}/s${seed}`, checkpoints: [checkpoint(2), checkpoint(4)],
    variant: [{ address: { path: ["lr"] }, value: lr }, { address: { path: ["seed"] }, value: seed }] });
  const listed = { ...SWEEP, experiments: [...SWEEP.experiments, unanalysed(3, 1), unanalysed(3, 2)] };
  const answer = answerResults([]);
  await resultsPage((url, how) => (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints` ? json(listed) : answer(url, how)));
  const seed2 = await screen.findByRole("treeitem", { name: "seed 2, 2 runs, none analysed" });
  expect(seed2.getAttribute("aria-expanded")).toBeNull();                                      // not a branch to open
  const runsShown = () => screen.queryAllByRole("treeitem").filter((item) => /\/s2\)/.test(item.getAttribute("aria-label")!));
  fireEvent.click(seed2);
  fireEvent.keyDown(seed2, { key: "ArrowRight" });
  fireEvent.keyDown(seed2, { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  expect(runsShown()).toEqual([]);
  expect(screen.getByRole("treeitem", { name: /^seed 1, / }).getAttribute("aria-expanded")).toBe("true");   // the analysed open as before
  expect(screen.getByRole("treeitem", { name: "lr 3 (lr3/s1)" })).toBeTruthy();                // a run alone: a row as before
});

test("along training, only analysed checkpoints are drawn; a stretch of others is a break that says which checkpoints it hides", async () => {
  // lr1/s1 checkpointed on to 12; analysed at 2 and 4 only: 6, 8 and 10 lie between 4 and the end, none analysed.
  const listed = { ...SWEEP, experiments: SWEEP.experiments.map((each) => (each.experiment === "lr1/s1"
    ? { ...each, checkpoints: [2, 4, 6, 8, 10, 12].map(checkpoint) } : each)) };
  const answer = answerResults([]);
  await resultsPage((url, how) => (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints` ? json(listed) : answer(url, how)));
  // On the scale (every run's) and on lr1/s1's row (its own): one break after 4, where 6 to 12 are.
  expect(await screen.findByRole("img", { name: "4 checkpoints not analysed (iterations 6–12)" })).toBeTruthy();
  expect(screen.getAllByRole("img", { name: /^\d+ checkpoints? not analysed/ })).toHaveLength(1);
  expect(screen.getByRole("img", { name: "lr1/s1: 4 checkpoints not analysed (iterations 6–12)" })).toBeTruthy();
  // Not drawn, however it is zoomed: only the analysed checkpoints are, evenly apart.
  const x = (name: RegExp) => Number(screen.getByLabelText(name).querySelector("circle.dot")!.getAttribute("cx"));
  expect(screen.queryByLabelText(/lr1\/s1 at 12$/)).toBeNull();
  const [two, four] = [x(/lr1\/s1 at 2$/), x(/lr1\/s1 at 4$/)];
  expect(four).toBeGreaterThan(two);
  // What the dots are: said beside the tree (no plain checkpoints: none is drawn).
  expect(within(screen.getByRole("list", { name: "What the dots are" })).getAllByRole("listitem").map((each) => each.textContent))
    .toEqual(["analysed", "selected"]);
  expect(screen.getByLabelText("How many selected").textContent).toContain("3 of 3 analysed checkpoints selected");   // picking as before
});

test("each line chart colours its lines by a setting of its own: the overview's choice leaves the others as they were", async () => {
  const three = { ...MEASURED, settings: [...MEASURED.settings, { name: "wd", of: "training", values: [0, 1, 2], seed: false },
    { name: "bs", of: "training", values: [8, 16], seed: false }] };
  await resultsPage(answerResults([], three));
  await screen.findByRole("figure", { name: "acc vs iteration" });
  expect(screen.queryByRole("combobox", { name: "color by" })).toBeNull();               // not the page's any more
  const colour = (chart: string) => screen.getByRole("combobox", { name: `${chart}: color by` }) as HTMLInputElement;
  expect(colour("acc vs iteration").value).toBe("lr");                                  // the fewest values first
  fireEvent.click(await optionOf(colour("acc vs iteration"), "wd"));
  await waitFor(() => expect(colour("acc vs iteration").value).toBe("wd"));
  await addChart({ x: PLACE, y: "acc" }, [["y: transform", "Δ vs previous checkpoint"]]);
  await waitFor(() => expect(colour(MOVED).value).toBe("lr"));                                 // a chart of its own
  expect(colour("acc vs iteration").value).toBe("wd");
  const overview = screen.getByRole("region", { name: /^Overview: / });
  fireEvent.click(within(within(overview).getByRole("radiogroup", { name: /: view$/ })).getByRole("radio", { name: "Heatmap" }));
  expect(within(overview).queryByRole("combobox", { name: /color by$/ })).toBeNull();   // a grid has no lines to colour
});

test("selections: each its own picks and charts, in tabs; a new one picks nothing, a duplicate starts as its original; renamed and closed", async () => {
  await resultsPage(answerResults([]));
  await addChart({ x: PLACE, y: "acc" }, [["y: transform", "Δ vs previous checkpoint"]]);
  const tab = (name: string) => within(screen.getByRole("tablist", { name: "Selections" })).getByRole("tab", { name });
  const picked = () => screen.getByLabelText("How many selected").textContent;
  expect(tab("Selection 1").getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByRole("button", { name: "Close Selection 1" })).toBeNull();                 // never the last

  fireEvent.click(screen.getByRole("button", { name: "Add a new selection of analysed checkpoints" }));
  expect(tab("Selection 2").getAttribute("aria-selected")).toBe("true");
  expect(picked()).toBe("0 of 3 analysed checkpoints selected");
  expect(screen.getByRole("status").textContent).toMatch(/^Select analysed checkpoints on the tree/);

  fireEvent.click(tab("Selection 1"));                                                          // as it was left
  expect(picked()).toBe("3 of 3 analysed checkpoints selected");
  expect(await screen.findByRole("region", { name: MOVED })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Duplicate Selection 1" }));
  expect(tab("Selection 1 (copy)").getAttribute("aria-selected")).toBe("true");
  expect(picked()).toBe("3 of 3 analysed checkpoints selected");                                   // its picks and charts, copied
  expect(await screen.findByRole("region", { name: MOVED })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));                     // its own: the original keeps its
  fireEvent.doubleClick(tab("Selection 1 (copy)"));
  const name = screen.getByRole("textbox", { name: "Name of Selection 1 (copy)" });
  fireEvent.change(name, { target: { value: "lr only" } });
  fireEvent.keyDown(name, { key: "Enter" });
  expect(tab("lr only").getAttribute("aria-selected")).toBe("true");
  fireEvent.click(tab("Selection 1"));
  expect(picked()).toBe("3 of 3 analysed checkpoints selected");

  fireEvent.click(screen.getByRole("button", { name: "Close lr only" }));
  expect(within(screen.getByRole("tablist", { name: "Selections" })).getAllByRole("tab").map((each) => each.textContent)).toEqual(["Selection 1", "Selection 2"]);
});

test("how far a quantity moved, and a single value over two settings, are charts of their own", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  const three = { ...MEASURED, settings: [...MEASURED.settings, { name: "wd", of: "training", values: [0, 1], seed: false },
    { name: "bs", of: "training", values: [8, 16], seed: false }] };
  await resultsPage(answerResults(asked, three, sent));
  await screen.findByRole("figure", { name: "acc vs iteration" });
  const chartBody = () => lastBody(asked, sent, "chart");

  await addChart({ x: PLACE, y: "acc" }, [["y: transform", "Δ vs previous checkpoint"]]);
  expect(await screen.findByRole("figure", { name: MOVED })).toBeTruthy();
  expect(chartBody().measures[0]).toMatchObject({ quantity: "acc", change: "previous", distance: "l2" });
  const moved = screen.getByRole("region", { name: MOVED });
  fireEvent.click(within(moved).getByRole("button", { name: /^More for / }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit chart…", hidden: true }));
  const dialog = await screen.findByRole("dialog", { name: "Edit chart" });
  await pickIn(dialog, {}, [["y: transform", "Δ vs final checkpoint"]]);
  fireEvent.click(within(within(dialog).getByRole("radiogroup", { name: "y: distance" })).getByRole("radio", { name: "‖Δ‖₂ / ‖x‖₂ (relative L2)" }));
  const show = within(dialog).getByRole("button", { name: "Apply" });
  await waitFor(() => expect(show).toHaveProperty("disabled", false));
  fireEvent.click(show);
  await waitFor(() => expect(chartBody().measures[0]).toMatchObject({ quantity: "acc", change: "final", distance: "relative" }));

  await addChart({ x: "wd", y: "lr", colour: "acc" });                                         // across, up, the value
  const chart = await screen.findByRole("region", { name: "acc vs wd × lr" });
  expect(await within(chart).findByRole("figure", { name: "acc vs wd × lr" })).toBeTruthy();
  expect([chartBody().keep, chartBody().held, chartBody().averaged]).toEqual([["wd", "lr"], {}, []]);
  fireEvent.click(within(chart).getByRole("button", { name: /^More for / }));
  expect(await screen.findByRole("menuitem", { name: "Duplicate", hidden: true })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Freeze to this selection", hidden: true })).toBeTruthy();  // of the picks, as every chart
  fireEvent.click(await optionOf(within(chart).getByRole("combobox", { name: "bs" }), "= 16"));
  await waitFor(() => expect(chartBody().held).toEqual({ bs: 16 }));
  fireEvent.click(await optionOf(within(chart).getByRole("combobox", { name: "bs" }), "average"));
  await waitFor(() => expect([chartBody().held, chartBody().averaged]).toEqual([{}, ["bs"]]));
});

test("a value alone is its spread over the analyses picked, a strip of dots or a histogram; one value over one setting", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  await resultsPage(answerResults(asked, MEASURED, sent));
  await screen.findByRole("figure", { name: "acc vs iteration" });
  const chartBody = () => lastBody(asked, sent, "chart");

  await addChart({ x: "acc" });                                                                // nothing else: its spread
  const spread = await screen.findByRole("region", { name: "acc distribution" });
  expect(await within(spread).findByRole("figure", { name: "acc distribution" })).toBeTruthy();
  expect([chartBody().keep, chartBody().bins, chartBody().checkpoints.length]).toEqual([[], null, 3]);
  fireEvent.click(within(spread).getByRole("radio", { name: "Histogram" }));
  await waitFor(() => expect(chartBody().bins).toBe(20));
  expect([sent[asked.map((url) => url.pathname).lastIndexOf("/api/v1/presentation/analysis/chart")]!.method, chartBody().checkpoints.length]).toEqual(["POST", 3]);
  expect(await within(spread).findByRole("figure", { name: "acc distribution" })).toBeTruthy();

  await addChart({ x: "lr", y: "acc" });                                                       // one setting across, the value up
  const over = await screen.findByRole("region", { name: "acc vs lr" });
  expect(await within(over).findByRole("figure", { name: "acc vs lr" })).toBeTruthy();
  expect(chartBody().keep).toEqual(["lr"]);
  expect(within(over).getByRole("combobox", { name: "iteration" })).toBeTruthy();  // held at one place, changed on it
});

test("one value against another: a chart of its own, coloured by a setting; a third added by picking again", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  await resultsPage(answerResults(asked, MEASURED, sent));
  await screen.findByRole("figure", { name: "acc vs iteration" });
  await addChart({ x: "acc", y: "n", colour: "lr" });
  const figure = await screen.findByRole("figure", { name: "n vs acc" });
  expect([lastBody(asked, sent, "chart").measures.map((each) => each.quantity), lastBody(asked, sent, "chart").keep]).toEqual([["acc", "n"], []]);
  expect(within(figure).getByText("coloured by lr")).toBeTruthy();
  expect(within(figure).getByText("a note of the chart")).toBeTruthy();
  const chart = screen.getByRole("region", { name: "n vs acc" });
  expect(within(chart).queryByRole("combobox", { name: /reduce over samples/ })).toBeNull();        // each measure's chosen where picked
  fireEvent.click(within(chart).getByRole("button", { name: /^More for / }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit chart…", hidden: true }));
  const dialog = await screen.findByRole("dialog", { name: "Edit chart" });
  await pickIn(dialog, { z: "norm[layer=…]" }, [["z: entries", "fc2"]]);
  const show = within(dialog).getByRole("button", { name: "Apply" });
  await waitFor(() => expect(show).toHaveProperty("disabled", false));
  fireEvent.click(show);
  expect(await screen.findByRole("region", { name: "n vs acc and norm[fc2]" })).toBeTruthy();
  await waitFor(() => expect(lastBody(asked, sent, "chart").measures.map((each) => each.entry ?? each.quantity)).toEqual(["acc", "n", "fc2"]));
});

test("picking a chart: what is offered, found by name in its groups; a slot it cannot go in says why; across and up swapped; the chart named as picked", async () => {
  await resultsPage(answerResults([]));
  const add = await screen.findByRole("button", { name: "Add chart" });
  await waitFor(() => expect(add).toHaveProperty("disabled", false));
  fireEvent.click(add);
  const dialog = await screen.findByRole("dialog", { name: "Add chart" });
  const rows = (group: string) => within(within(dialog).getByRole("group", { name: group })).getAllByRole("button", { name: /^Add / })
    .map((each) => each.getAttribute("aria-label"));
  expect([rows("Training"), rows("Hyperparameters"), rows("Metric dimensions"), rows("Metrics")]).toEqual([["Add iteration"], ["Add lr"], ["Add layer"],
    ["Add acc", "Add n", "Add norm[layer]", "Add norm[layer=…]"]]);
  const search = within(dialog).getByRole("textbox", { name: "Filter fields" });
  fireEvent.change(search, { target: { value: "NOR" } });
  expect([within(dialog).queryByRole("group", { name: "Hyperparameters" }), rows("Metrics")]).toEqual([null, ["Add norm[layer]", "Add norm[layer=…]"]]);
  fireEvent.change(search, { target: { value: "" } });
  const said = () => within(dialog).getByRole("status", { name: "The chart chosen" }).textContent;
  await waitFor(() => expect(said()).toBe("To make a chart: place a measure"));
  const deep = within(dialog).getByRole("button", { name: "Put acc in z" });
  expect(deep.getAttribute("aria-disabled")).toBe("true");                                    // the core says it cannot, and why
  fireEvent.mouseEnter(deep);
  expect(await screen.findByText("Not in z: rule 14: a third goes with something up")).toBeTruthy();
  fireEvent.click(deep);                                                                       // so nothing is put there
  expect(within(dialog).getByRole("group", { name: "z" }).textContent).toContain("Drop a field here");
  fireEvent.click(within(dialog).getByRole("button", { name: "Add acc" }));                   // by its name: the first slot it fits
  await waitFor(() => expect(said()).toBe("acc distribution — distribution"));
  await pickIn(dialog, { y: PLACE });
  await waitFor(() => expect(said()).toBe("acc vs iteration — line"));
  fireEvent.click(within(dialog).getByRole("button", { name: "Swap x and y" }));
  expect([within(dialog).getByRole("group", { name: "x" }).textContent, within(dialog).getByRole("group", { name: "y" }).textContent])
    .toEqual([expect.stringContaining("iteration"), expect.stringContaining("acc")]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Put acc in x" }));       // moved there, in place of what was
  expect(within(dialog).getByRole("group", { name: "y" }).textContent).toContain("Drop a field here");
  fireEvent.click(within(dialog).getByRole("button", { name: "Clear x" }));
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Add" })).toHaveProperty("disabled", true));
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.getByText(/^No charts yet/)).toBeTruthy();
});

test("a number opens its side panel: what it says, the run at its other points, its analysis; two marked there are compared", async () => {
  await resultsPage(answerResults([]));
  const table = await numbers();
  fireEvent.click(within(table).getByRole("button", { name: "0.64" }));
  let panel = await screen.findByRole("dialog", { name: "lr=2 at 4" });
  const said = () => within(screen.getByRole("table", { name: "Its numbers" })).getAllByRole("row").map((row) => row.textContent);
  expect(said()).toEqual(expect.arrayContaining(["acc (mean)0.64", "samples4", "analysed2 times; newest shown"]));
  expect(within(panel).getByText("1 older analysis of this checkpoint, not shown").getAttribute("title")).toBe("eval/test/009");

  fireEvent.click(within(table).getByRole("button", { name: "0.71" }));
  panel = await screen.findByRole("dialog", { name: "lr=1 at 4" });
  expect(within(panel).getByRole("link", { name: "Open its analysis: its logs and recorded data" }).getAttribute("href")).toBe("/launches/eval-1/experiments/eval/test/000");
  fireEvent.click(within(panel).getByRole("button", { name: "Mark as A to compare its recorded data" }));
  const bar = screen.getByRole("group", { name: "Marked to compare" });
  expect(within(bar).getByText("mark another result to compare with")).toBeTruthy();
  expect(rowsOf(table)[0]).toEqual(["lr=1", "0.5", "0.71A"]);                                 // the letter in its cell

  fireEvent.click(within(within(panel).getByRole("group", { name: "Same run, other checkpoints" })).getByRole("button", { name: "2: 0.5" }));
  panel = await screen.findByRole("dialog", { name: "lr=1 at 2" });
  fireEvent.click(within(panel).getByRole("button", { name: "Mark as B to compare its recorded data" }));
  const link = within(bar).getByRole("link", { name: "Compare their recorded data" });
  const search = new URL(link.getAttribute("href")!, "http://x").searchParams;
  expect([search.get("a"), search.get("b")].map((value) => JSON.parse(value!))).toEqual([
    { mission: "eval-1", experiment: "eval/test/000" }, { mission: "eval-1", experiment: "eval/test/002" },
  ]);
  fireEvent.click(within(panel).getByRole("button", { name: "Marked as B: unmark" }));
  expect(within(bar).queryByRole("link", { name: "Compare their recorded data" })).toBeNull();
  fireEvent.click(within(bar).getByRole("button", { name: "Clear" }));
  expect(screen.queryByRole("group", { name: "Marked to compare" })).toBeNull();
});

test("a launch whose analyses did not run this file says there are no results yet", async () => {
  await resultsPage(answerResults([], json({ code: "invalid", message: "no analysis ran configs/analysis.yaml; they ran: configs/other.yaml", problems: [] }, 422)), { pick: false });
  expect(await screen.findByText(/No results of this analysis for this launch yet/)).toBeTruthy();
});

test("a launch is analysed when it ends: a launch of the session file's mission, run after it", async () => {
  const { sent } = await listedTree(answerNone, true);
  const { asked } = await analysisPrepared(await within(await shownCard()).findByRole("button", { name: "Analyse when it ends" }), sent);
  expect(asked).toMatchObject({ edit: { base_file: ANALYSIS }, analysed: { mission: SOURCE, when_it_ends: true } });
  expect(asked.analysed).not.toHaveProperty("picks");
});

const WHEN_IT_ENDS: Mission = {
  ...DRAFT,
  after: [SOURCE],
  jobs: { analysis: { recipes: [{ name: "when-it-ends", from_mission: { id: SOURCE, checkpoint: "latest" } }] } },
};

test("an analysis run after its training says each checkpoint is chosen when its task starts, and can stop waiting", async () => {
  const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&afterIt=true`, (url, sent) => {
    if (url.pathname === "/api/v1/mission-draft/analysis-after") return json(WHEN_IT_ENDS);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") {
      const mission = (sent.body as { mission: Mission }).mission;
      const after = Array.isArray(mission.after);
      return json({
        warnings: [],
        experiments: [{ name: "analysis/when-it-ends/000", group: "analysis", experiment: "when-it-ends", variant: [], config_file: null,
                        source: after
                          ? { mission: SOURCE, experiment: "cpu/seeds/000", iteration: null, checkpoint: null, chosen_at_start: { mission_dir: "/m" } }
                          : { mission: SOURCE, experiment: "cpu/seeds/000", iteration: 4, checkpoint: "/m/iteration_4" } }],
        problems: [],
      });
    }
    return undefined;
  });
  const analysed = await screen.findByLabelText("Checkpoints analysed");
  expect(within(analysed).getByText(/checkpoint latest · chosen when each task starts/)).toBeTruthy();
  const table = await screen.findByRole("table", { name: "Experiments" });
  expect(await within(table).findByText("cpu/seeds/000 @ newest, when it starts")).toBeTruthy();
  expect(bridge.sent.find((item) => item.url.pathname === "/api/v1/mission-draft/analysis-after")?.body)
    .toEqual({ session_file: ANALYSIS, mission: SOURCE });

  const waits = within(analysed).getByRole("switch", { name: "Run after it" });
  expect(waits).toHaveProperty("checked", true);
  fireEvent.click(waits);
  expect(await within(table).findByText("cpu/seeds/000 @ 4", {}, { timeout: 3000 })).toBeTruthy();
  const last = bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").at(-1);
  expect((last?.body as { mission: Mission }).mission).not.toHaveProperty("after");
});

test("an analysis not ended yet (one run after the mission waits for it) says so on its card, looked up on its host", async () => {
  const answer = answerAnalyses([]);
  // As the bridge lists them: `active` is known only to a listing that looks on the hosts.
  await listedTree((url) => {
    if (url.pathname !== "/api/v1/missions") return answer(url);
    return url.searchParams.get("active") === "true"
      ? json({ ...NO_ANALYSES, items: [{ mission: "eval-2", active: true, state: "running", experiment_count: 3, experiment_states: { completed: 2, running: 1 } }] })
      // As last observed: eval-1 last seen running (ended since: not among those running), eval-3 seen ended.
      : json({ ...NO_ANALYSES, items: [{ mission: "eval-1", active: null, state: "running", state_is_final: false },
        { mission: "eval-2", active: null, state: null, state_is_final: false }, { mission: "eval-3", active: false, state: "completed", state_is_final: true }] });
  });
  // Its card says its state as its host has it, and its experiments'; one last seen running says nothing it may no longer be.
  const running = await screen.findByRole("region", { name: "Analysis launch eval-2" });
  expect(await within(running).findByText("running")).toBeTruthy();
  expect(within(running).getByText(/Its experiments: 2 completed, 1 running\./)).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Analysis launch eval-3" })).getByText("completed")).toBeTruthy();
  expect(within(running).getByRole("link", { name: "eval-2" }).getAttribute("href")).toBe("/launches/eval-2");
  expect(within(screen.getByRole("region", { name: "Analysis launch eval-1" })).queryByText("running")).toBeNull();
  expect(screen.getByText("1 analysis waiting or running: their results show as they end")).toBeTruthy();
});

test("a mission no analysis analyses is not looked up on its host", async () => {
  const asked: URL[] = [];
  await listedTree((url) => {
    if (url.pathname !== "/api/v1/missions") return undefined;
    asked.push(url);
    return json(NO_ANALYSES);
  });
  await screen.findByText(/No analysis of these checkpoints found/);
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.some((url) => url.searchParams.get("active") === "true")).toBe(false);
});

const CAMPAIGN_ANALYSIS = "campaigns/ICML/sessions/analysis/attention.yaml";
const ICML = { name: "ICML", description: "", folder: "campaigns/ICML", problem: null, sessions: [], missions: [],
               shared_components: [], other_files: [] };

test.each([
  ["picked checkpoints", `analyse=${SOURCE}&picks=${encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }))}`,
   "/api/v1/mission-draft/analysis", DRAFT],
  ["when it ends", `analyse=${SOURCE}&afterIt=true`, "/api/v1/mission-draft/analysis-after", WHEN_IT_ENDS],
])("an analysis (%s) of a campaign's session file is saved in that campaign, in a file of its own", async (_, search, route, draft) => {
  renderAt(`/mission-files/new?from=${CAMPAIGN_ANALYSIS}&${search}`, (url) => {
    if (url.pathname === route) return json(draft);
    if (url.pathname === "/api/v1/campaigns") return json([ICML]);
    if (url.pathname === `/api/v1/session-addresses/${CAMPAIGN_ANALYSIS}`) return json({ path: CAMPAIGN_ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  });
  const path = await screen.findByLabelText("Mission file");
  // A file of its own in the launch-analysis folder: the session, the launch analysed, when it was opened.
  expect((path as HTMLInputElement).value).toMatch(/^campaigns\/ICML\/missions\/launch-analysis\/analysis-train-\d{8}T\d{6}Z\.yaml$/);
});

function gridFor(path: string) {
  return renderWithRouter(path, answering(answerNone));
}

test("the checkpoints are read from the host once as the launch page opens, and again on Refresh", async () => {
  const { asked } = gridFor(`/launches/${SOURCE}`);
  const readings = () => asked.filter((url) => url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`).length;
  await runsTree();
  expect(readings()).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(readings()).toBe(2));
});

test("the launch page shows its checkpoints on its run tree, to select and analyse there", async () => {
  gridFor(`/launches/${SOURCE}`);
  await runsTree();
  expect(screen.getByRole("checkbox", { name: "Select lr1/s1 at 4" })).toBeTruthy();
  expect(screen.getByText(/1 checkpoint without an iteration cannot be placed/)).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Analyse these checkpoints" })).toBeNull();
});

test("an address of an experiment's analysis opens the launch page, the experiment's newest checkpoint selected", async () => {
  for (const path of [`/launches/${SOURCE}?analyseExperiment=lr1/s1`, `/launches/${SOURCE}/analysis?experiment=lr1/s1`]) {
    const { router, sent } = gridFor(path);
    await runsTree();
    expect(router.state.location.pathname).toBe(`/launches/${SOURCE}`);
    const analyse = await within(await shownCard()).findByRole("button", { name: "Analyse selected checkpoints (1)" });
    expect((await analysisPrepared(analyse, sent)).asked.analysed).toEqual({ mission: SOURCE, picks: { "lr1/s1": [4] } });
    cleanup();
  }
});

test("opened to analyse an experiment without a listed checkpoint, the page says so and selects nothing", async () => {
  gridFor(`/launches/${SOURCE}/analysis?experiment=lr3/s1`);
  expect(await screen.findByText("lr3/s1 has no complete checkpoint listed here.")).toBeTruthy();
  expect(await within(await shownCard()).findByRole("button", { name: "Analyse selected checkpoints (0)" })).toHaveProperty("disabled", true);
});

const BY_RULE: Mission = {
  ...DRAFT,
  jobs: { analysis: { recipes: [{ name: "checkpoints-by-rule", from_mission: {
    id: SOURCE, experiments: ["cpu/seeds/000"], checkpoint: { multiple_of: 1000, latest: 2 } } }] } },
};

test("an analysis of the checkpoints a rule chooses opens in the builder with the rule kept, said in words", async () => {
  const rule = encodeURIComponent(JSON.stringify({ multiple_of: 1000, latest: 2 }));
  const experiments = encodeURIComponent(JSON.stringify(["cpu/seeds/000"]));
  const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&rule=${rule}&experiments=${experiments}`, (url) => {
    if (url.pathname === "/api/v1/mission-draft/analysis-by-rule") return json(BY_RULE);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  });
  const analysed = await screen.findByLabelText("Checkpoints analysed");
  expect(within(analysed).getByText(/cpu\/seeds\/000 · checkpoint by rule: a multiple of 1000, each experiment's newest 2/)).toBeTruthy();
  const asked = bridge.sent.find((item) => item.url.pathname === "/api/v1/mission-draft/analysis-by-rule");
  expect(asked?.body).toEqual({ session_file: ANALYSIS, mission: SOURCE, rule: { multiple_of: 1000, latest: 2 }, experiments: ["cpu/seeds/000"] });
});

test("a rule that cannot be read is said, not guessed", async () => {
  for (const rule of ["nope", encodeURIComponent("{}"), encodeURIComponent('{"every":2}'), encodeURIComponent('{"latest":0}')]) {
    const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&rule=${rule}`, () => undefined);
    expect(await screen.findByText("Could not read the rule")).toBeTruthy();
    expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/mission-draft/analysis-by-rule")).toBe(false);
    cleanup();
  }
});

test("the checkpoints a rule matches are analysed by the rule, in a launch of the session file's mission", async () => {
  const { sent } = await listedTree();
  await screen.findByRole("region", { name: "New analysis" });
  expect(within(card()).queryByRole("button", { name: /Analyse matching/ })).toBeNull();     // only with the rule open
  fireEvent.click(screen.getByRole("button", { name: "Select by rule" }));
  expect(within(card()).queryByRole("button", { name: /Analyse matching \([1-9]/ })).toBeNull();     // no rule given yet
  const rule = await screen.findByRole("group", { name: "Select by rule" });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  const { title, asked } = await analysisPrepared(await within(card()).findByRole("button", { name: "Analyse matching (2)" }), sent);
  expect(title).toBe(`Analyse 2 checkpoints matching the rule of ${SOURCE}`);
  expect(asked).toMatchObject({ edit: { base_file: ANALYSIS }, analysed: { mission: SOURCE, rule: { multiple_of: 4 }, experiments: [] } });
  expect(asked.analysed).not.toHaveProperty("picks");
});

test("an analysis's experiments are each given the GPUs its session needs, where nothing else says their GPUs", async () => {
  // Nothing chosen or remembered, and the project says none: each would hold the host's whole pool, one after another.
  const { sent } = await listedTree((url) => (url.pathname === "/api/v1/session-edits/launch-check"
    ? json({ warnings: [], gpus_needed: 2, problems: [] }) : undefined));
  fireEvent.click(box("Select lr1/s1 at 4"));
  fireEvent.click(box("Select lr2/s1 at 4"));
  const { asked } = await analysisPrepared(await within(card()).findByRole("button", { name: "Analyse selected checkpoints (2)" }), sent,
    (dialog) => waitFor(() => expect((within(dialog).getByLabelText("GPUs") as HTMLInputElement).value).toBe("2")));
  expect(asked).toMatchObject({ gpus: 2, analysed: { mission: SOURCE } });         // shown in the box, and changed there like any choice
});

test("on a host that takes no session file by itself, the box leads to a mission file for the same analysis", async () => {
  await listedTree((url) => (url.pathname.startsWith("/api/v1/launch-defaults/")
    ? json({ ...LAUNCH_DEFAULTS, scheduler: "slurm", gpu_pool: null, refused: "host 'cluster' runs jobs with slurm, which needs an allocation" }) : undefined));
  fireEvent.click(box("Select lr1/s1 at 4"));
  fireEvent.click(await within(card()).findByRole("button", { name: "Analyse selected checkpoints (1)" }));
  const dialog = await screen.findByRole("dialog");
  const builder = new URL((await within(dialog).findByRole("link", { name: "Make a mission file for this analysis" })).getAttribute("href")!, "http://x");
  expect(builder.pathname).toBe("/missions/new");
  expect([builder.searchParams.get("from"), builder.searchParams.get("analyse"), JSON.parse(builder.searchParams.get("picks")!)])
    .toEqual([ANALYSIS, SOURCE, { "lr1/s1": [4] }]);
  expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Preview" }).disabled).toBe(true);
});

test("the numbers of 230 runs at 40 checkpoints draw those in view", async () => {
  const at = Array.from({ length: 40 }, (_, k) => (k + 1) * 100);
  const runs = Array.from({ length: 230 }, (_, index) => ({ launch: SOURCE, experiment: `cpu/${String(index).padStart(3, "0")}`, settings: { lr: index }, checkpoints: at, analysed_with: [], total_iterations: null }));
  const listed = { ...SWEEP, experiments: runs.map((run) => withSettings({ experiment: run.experiment, variant: [{ address: { path: ["lr"] }, value: run.settings.lr }],
    checkpoints: at.map((iteration) => ({ ...checkpoint(iteration), total_iterations: 4000 })) })) };
  const many: Model<"AnalysisQuantitiesView"> = { ...MEASURED, runs, settings: [{ name: "lr", of: "training", values: runs.map((_, index) => index), seed: false }] };
  const cells = runs.flatMap((run, index) => Array.from({ length: 40 }, (_, k) => resultCell(run.experiment, (k + 1) * 100, index + k / 100)));
  await resultsPage((url, how) => {
    if (url.pathname.endsWith("/analysis/quantities")) return json(many);
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`) return json(listed);
    if (url.pathname.endsWith("/analysis/values")) return json({ ...VALUES, cells });
    return answerResults([])(url, how);
  });
  const table = await numbers();
  expect(within(table).getByRole("button", { name: "Sort by the values at 100" })).toBeTruthy();
  expect(within(table).queryByRole("button", { name: "Sort by the values at 4000" })).toBeNull();   // out of view
  expect(within(table).getAllByRole("row").length).toBeLessThan(60);
  expect(rowsOf(table)[0]![0]).toBe("lr=0");
});

test("a quantity with entries, as numbers: its entries chosen as on its lines, a row per entry or held at one", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  const answer = answerResults(asked, MEASURED, sent);
  const layers = ["fc1", "fc2"];
  await resultsPage((url, how) => {
    const route = url.pathname.split("/api/v1/presentation/analysis/")[1];
    const body = how?.body as Parameters<typeof charted>[0] | undefined;
    // Every entry's cells of norm (fc1's ten times acc, fc2's a hundred), and its chart with its entries' axis.
    if (route === "values" && url.searchParams.get("quantity") === "norm" && !url.searchParams.get("entry")) {
      return json({ ...VALUES, quantity: "norm", axis: "layer",
        cells: layers.flatMap((entry, index) => VALUES.cells.map((each) => ({ ...each, entry, value: each.value! * 10 ** (index + 1) }))) });
    }
    if (route === "chart" && body?.measures[0]?.quantity === "norm" && body.keep.length === 1) {
      answer(url, how);
      const made = charted(body, MEASURED);
      const held = body.held?.layer ?? null;
      return json({ ...made, coordinates: [...made.coordinates,
        { name: "layer", of: "entries", ordered: false, values: layers, treatment: held === null ? "series" : "held", held }] });
    }
    return answer(url, how);
  });
  await screen.findByRole("figure", { name: "acc vs iteration" });
  await addChart({ x: PLACE, y: "norm[layer]" });
  const chart = await screen.findByRole("region", { name: "norm vs iteration" });
  const view = (name: string) => fireEvent.click(within(within(chart).getByRole("radiogroup", { name: /: view$/ })).getByRole("radio", { name }));
  const layer = () => within(chart).findByRole("combobox", { name: "layer" });
  expect(await layer()).toHaveProperty("value", "split");                                    // on its lines: a line per entry

  const table = await numbers("norm");                                                       // as numbers: chosen there too
  expect(await layer()).toHaveProperty("value", "split");
  expect(rowsOf(table)).toEqual([
    ["fc1 · lr=1", "5", "7.1"], ["fc1 · lr=2", "—", "6.4(2)"], ["fc2 · lr=1", "50", "71"], ["fc2 · lr=2", "—", "64(2)"]]);
  fireEvent.click(await optionOf(await layer(), "= fc2"));                                   // held at one: a row per run, of it
  await waitFor(() => expect(rowsOf(within(chart).getByRole("table", { name: "norm: table" }))).toEqual([["lr=1", "50", "71"], ["lr=2", "—", "64(2)"]]));
  expect(await layer()).toHaveProperty("value", "= fc2");

  view("Lines");                                                                             // the same choice on its lines
  await waitFor(() => expect(lastBody(asked, sent, "chart").held).toEqual({ layer: "fc2" }));
  expect(await layer()).toHaveProperty("value", "= fc2");
});
