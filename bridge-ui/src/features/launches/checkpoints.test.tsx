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
import { latestOfEach, picksOf } from "./checkpointPicks";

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
    { experiment: "cpu/seeds/000", variant: [], checkpoints: [checkpoint(2), checkpoint(4)] },
    { experiment: "cpu/seeds/001", variant: [], checkpoints: [checkpoint(null)] },
    { experiment: "cpu/seeds/002", variant: [], checkpoints: [] },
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

test("an analysis of picked checkpoints opens in the builder, each experiment naming what it analyses", async () => {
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

test("picked checkpoints that cannot be read are said, not guessed", async () => {
  for (const picks of ["nope", encodeURIComponent('{"cpu/seeds/000":[1.5]}'), encodeURIComponent("{}")]) {
    const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}`, () => undefined);
    expect(await screen.findByText("Could not read the picked checkpoints")).toBeTruthy();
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
    { experiment: "lr1/s1", variant: [{ address: { path: ["lr"] }, value: 1 }, { address: { path: ["seed"] }, value: 1 }], checkpoints: [checkpoint(2), checkpoint(4)] },
    { experiment: "lr1/s2", variant: [{ address: { path: ["lr"] }, value: 1 }, { address: { path: ["seed"] }, value: 2 }], checkpoints: [checkpoint(2)] },
    { experiment: "lr2/s1", variant: [{ address: { path: ["lr"] }, value: 2 }, { address: { path: ["seed"] }, value: 1 }], checkpoints: [checkpoint(4), checkpoint(null)] },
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

/** The launch's analysis page, its checkpoints listed. */
async function listedTree(analyses: (url: URL) => Response | undefined = answerNone, active = false) {
  const { router } = renderWithRouter(`/launches/${SOURCE}/analysis`, answering(analyses, active));
  return { router, tree: await runsTree() };
}

/** The results page of the analysis `ANALYSIS` on the launch's checkpoints, every analysed checkpoint
 * picked on its tree (`pick` false: none). */
async function resultsPage(analyses: (url: URL, sent: Sent) => Response | undefined, { pick = true } = {}) {
  const shown = renderWithRouter(`/launches/${SOURCE}/analysis/results?file=${encodeURIComponent(ANALYSIS)}`, answering(analyses));
  if (pick) fireEvent.click(await screen.findByRole("button", { name: "Pick every analysed checkpoint" }));
  return shown;
}

const card = () => screen.getByRole("region", { name: "New analysis" });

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
  return { router, asked: bridge.asked };
}

const box = (name: string) => screen.getByRole("checkbox", { name });
const checked = (name: string) => box(name).getAttribute("aria-checked") === "true";

test("a launch's checkpoints are the tree of its runs, a dot per checkpoint, picked one by one", async () => {
  const { tree } = await listedTree();
  expect(within(tree).getAllByRole("treeitem").map((node) => node.getAttribute("aria-label"))).toEqual([
    `${SOURCE}, 3 runs`, "lr 1, 2 runs", "seed 1 (lr1/s1)", "seed 2 (lr1/s2)", "lr 2 (lr2/s1)",
  ]);
  expect(screen.getByText(/1 checkpoint without an iteration cannot be placed/)).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Pick lr2/s1 at 2" })).toBeNull();          // it saved none at 2

  fireEvent.click(box("Pick lr1/s1 at 2"));
  fireEvent.click(box("Pick lr1/s2 at 2"));
  expect([checked("Pick lr1/s1 at 2"), checked("Pick lr1/s2 at 2"), checked("Pick lr1/s1 at 4")]).toEqual([true, true, false]);
  expect(within(tree).getByRole("treeitem", { name: "lr 1, 2 runs, 2 picked" })).toBeTruthy();
  fireEvent.click(box("Pick lr1/s1 at 2"));                                                    // picked: unpicked
  expect(checked("Pick lr1/s1 at 2")).toBe(false);
  expect(within(card()).getByRole("link", { name: "Analyse picked (1)" })).toBeTruthy();
});

test("a branch selected is where the latest of each and the rule pick, until every run is chosen again", async () => {
  const { tree } = await listedTree();
  fireEvent.click(within(tree).getByRole("treeitem", { name: "lr 1, 2 runs" }));
  expect(within(screen.getByLabelText("Selected branch")).getByText("lr 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Pick the latest of each of its 2 runs" }));
  expect(within(card()).getByRole("link", { name: "Analyse picked (2)" })).toBeTruthy();      // lr1/s1 at 4, lr1/s2 at 2
  fireEvent.click(screen.getByRole("button", { name: "Pick by rule" }));
  const rule = screen.getByRole("group", { name: "Pick by rule" });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 1 checkpoint in 1 experiment");
  fireEvent.click(screen.getByRole("button", { name: "Pick in every run" }));
  expect(screen.queryByLabelText("Selected branch")).toBeNull();
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 2 checkpoints in 2 experiments");
  fireEvent.click(screen.getByRole("button", { name: "Pick the latest of each" }));
  expect(within(card()).getByRole("link", { name: "Analyse picked (3)" })).toBeTruthy();
});

test("the checkpoints picked open the analysis builder with each experiment's iterations", async () => {
  const { router } = await listedTree();
  fireEvent.click(box("Pick lr1/s1 at 4"));
  fireEvent.click(box("Pick lr2/s1 at 4"));
  fireEvent.click(box("Pick lr1/s2 at 2"));
  expect((screen.getByRole("combobox", { name: "Analysis session file" }) as HTMLInputElement).value).toBe(ANALYSIS);    // not the training file
  fireEvent.click(await within(card()).findByRole("link", { name: "Analyse picked (3)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({
    from: ANALYSIS, analyse: SOURCE, picks: { "lr1/s1": [4], "lr1/s2": [2], "lr2/s1": [4] },
  });
});

test("checkpoints are picked by a rule: what it matches is said, and picking replaces the picks", async () => {
  const { router } = await listedTree();
  fireEvent.click(box("Pick lr1/s2 at 2"));
  fireEvent.click(screen.getByRole("button", { name: "Pick by rule" }));
  const rule = screen.getByRole("group", { name: "Pick by rule" });
  expect(within(rule).getByText("give at least one part of the rule")).toBeTruthy();
  expect(within(rule).getByRole("button", { name: "Pick matching" })).toHaveProperty("disabled", true);

  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 2 checkpoints in 2 experiments");
  fireEvent.click(within(rule).getByRole("button", { name: "Pick matching" }));
  expect([checked("Pick lr1/s1 at 4"), checked("Pick lr2/s1 at 4"), checked("Pick lr1/s2 at 2")]).toEqual([true, true, false]);

  fireEvent.click(await within(card()).findByRole("link", { name: "Analyse picked (2)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({ picks: { "lr1/s1": [4], "lr2/s1": [4] } });
});

test("a rule that can match nothing says why, and one that matches nothing picks nothing", async () => {
  await listedTree();
  fireEvent.click(screen.getByRole("button", { name: "Pick by rule" }));
  const rule = screen.getByRole("group", { name: "Pick by rule" });
  fireEvent.change(within(rule).getByLabelText("From iteration"), { target: { value: "4" } });
  fireEvent.change(within(rule).getByLabelText("To iteration"), { target: { value: "2" } });
  expect(within(rule).getByText("at_least is more than at_most, so nothing can match")).toBeTruthy();
  fireEvent.change(within(rule).getByLabelText("To iteration"), { target: { value: "" } });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "3" } });
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 0 checkpoints in 0 experiments");
  expect(within(rule).getByRole("button", { name: "Pick matching" })).toHaveProperty("disabled", true);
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
  tensorboard_command: null,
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

const MEASURED: Model<"AnalysisQuantitiesView"> = {
  analysis: ANALYSIS, launches: ["eval-1"], notes: [],
  quantities: [
    { name: "acc", kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean", "min", "max"], weight: "n", weighs: [], analyses: 3, axes: [] },
    { name: "n", kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean", "min", "max"], weight: null, weighs: ["acc"], analyses: 3, axes: [] },
    { name: "norm", kind: "family", axis: "layer", entries: ["fc1", "fc2"], role: "sample", fields: ["mean", "min", "max"], weight: null, weighs: [], analyses: 3,
      axes: [{ name: "layer", labels: ["fc1", "fc2"] }] },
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

const acrossLine = (lr: number, points: [number, number][]) => ({
  name: `lr=${lr}, seed=1`, settings: { lr, seed: 1 }, points: points.map(([x, mean]) => ({ x, sessions: 1, mean, deviation: null, low: mean, high: mean })),
});

/** The launch analysed by `eval-1`, which ran `ANALYSIS`: its quantities and their presentations. */
/** The analysis routes' answers; each request asked is in `asked` (its address) and `sent` (its method and body). */
function answerResults(asked: URL[], measured: Response | null = null, sent: Sent[] = []) {
  return (url: URL, how?: Sent) => {
    if (url.pathname === "/api/v1/missions") {
      return json(url.searchParams.get("active") === "true" ? NO_ANALYSES : { ...NO_ANALYSES, items: [{ mission: "eval-1", created: null }] });
    }
    if (!url.pathname.startsWith("/api/v1/presentation/analysis/")) return undefined;
    asked.push(url);
    sent.push(how ?? { method: "GET", body: undefined });
    const route = url.pathname.slice("/api/v1/presentation/analysis/".length);
    if (route === "quantities") return measured ?? json(MEASURED);
    if (route === "values") {
      const entry = url.searchParams.get("entry");
      return json(entry ? { ...VALUES, quantity: "norm", axis: "layer", cells: VALUES.cells.map((each) => ({ ...each, entry, value: each.value! * 10 })) } : VALUES);
    }
    const lines = [acrossLine(1, [[2, 0.5], [4, 0.71]]), acrossLine(2, [[4, 0.64]])];
    if (route === "across-checkpoints") return json({ quantity: "acc", field: "mean", x: "source iteration", lines, notes: [] });
    if (route === "change") return json({ quantity: "acc", field: "change from the previous checkpoint (mean)", x: "source iteration", lines, notes: [] });
    if (route === "over-training") {
      return json({
        quantity: "norm", field: "mean", role: "sample", repeats: "newest", axis: "layer", entries: ["fc1", "fc2"], low: 0, high: 9, notes: [], along: "iteration",
        lines: [{ name: "lr=1, seed=1", settings: { lr: 1, seed: 1 }, checkpoints: [2, 4], analyses: [1, 1], values: [[1, 2], [3, 4]] },
          { name: "lr=2, seed=1", settings: { lr: 2, seed: 1 }, checkpoints: [4], analyses: [1], values: [[5], [6]] }],
      });
    }
    return undefined;
  };
}

/** The chart of `quantity` through training, shown as its numbers. */
async function numbers(quantity = "acc", entry?: string) {
  const name = `${quantity}${entry ? ` · ${entry}` : ""} · through training`;
  const [chart] = await screen.findAllByRole("region", { name: (label) => label === name || label === `Overview: ${name}` });
  if (!chart) throw new Error(`no chart of ${name}`);
  const table = within(chart).queryByRole("table", { name: `${quantity}: the numbers` });
  if (table) return table;
  fireEvent.click(within(within(chart).getByRole("radiogroup", { name: /: shown as$/ })).getByRole("radio", { name: "Numbers" }));
  return within(chart).findByRole("table", { name: `${quantity}: the numbers` });
}

/** The option `name` of the select `box`, opened: among its own options (another select may list the same). */
async function optionOf(box: HTMLElement, name: string) {
  fireEvent.click(box);
  await waitFor(() => expect(box.getAttribute("aria-controls")).toBeTruthy());
  return within(document.getElementById(box.getAttribute("aria-controls")!)!).findByRole("option", { name, hidden: true });
}

/** What a chart across training is chosen by. */
const TRAINING = "training (each checkpoint's place along it)";

/** A chart added by its axes, each picked by what it is called: across, up (none: a value alone) and a third. */
async function addChart(x: string, y?: string, z?: string) {
  fireEvent.click(screen.getByRole("button", { name: "Add chart" }));
  const dialog = await screen.findByRole("dialog", { name: "Add a chart" });
  fireEvent.click(await optionOf(within(dialog).getByRole("combobox", { name: "Across (x)" }), x));
  if (y) fireEvent.click(await optionOf(within(dialog).getByRole("combobox", { name: "Up (y)" }), y));
  if (z) fireEvent.click(await optionOf(within(dialog).getByRole("combobox", { name: "Third (z)" }), z));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a chart" })).toBeNull());
}
const rowsOf = (table: HTMLElement) => within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));

test("an analysis's results: a quantity through training and its numbers, a row per run", async () => {
  const asked: URL[] = [];
  await resultsPage(answerResults(asked));
  expect(await screen.findByRole("figure", { name: "acc through training" })).toBeTruthy();     // opens as lines
  const table = await numbers();
  expect(within(table).getAllByRole("columnheader").map((each) => each.textContent)).toEqual(["run", "2", "4"]);
  expect(rowsOf(table)).toEqual([["lr=1", "0.5", "0.71"], ["lr=2", "—", "0.64(2)"]]);
  const measured = asked.find((url) => url.pathname.endsWith("/quantities"))!;
  expect([measured.searchParams.getAll("mission"), measured.searchParams.get("analysis"), measured.searchParams.get("seed_groups")]).toEqual([["eval-1"], ANALYSIS, "false"]);
  const through = asked.find((url) => url.pathname.endsWith("/across-checkpoints"))!;
  expect([through.searchParams.get("quantity"), through.searchParams.get("field"), through.searchParams.get("analysis")]).toEqual(["acc", "mean", ANALYSIS]);
  expect(screen.getByText("each value of acc is weighed by n")).toBeTruthy();
  expect(screen.getByText("of the training", { exact: false }).textContent).toContain("2 runs analysed");

  fireEvent.click(screen.getByRole("radio", { name: "higher" }));
  expect(rowsOf(table)).toEqual([["lr=1", "0.5 ★", "0.71 ★"], ["lr=2", "—", "0.64(2)"]]);
  fireEvent.click(within(table).getByRole("button", { name: "Sort by the values at 4" }));     // highest first
  fireEvent.click(within(table).getByRole("button", { name: "Sort by the values at 4" }));     // then lowest first
  expect(rowsOf(table).map((row) => row[0])).toEqual(["lr=2", "lr=1"]);
});

test("the overview: the first chart, its quantity picked in its title, folded away but never removed, as it was left", async () => {
  const asked: URL[] = [];
  const shown = await resultsPage(answerResults(asked));
  const overview = await screen.findByRole("region", { name: "Overview: acc · through training" });
  expect(within(overview).queryByRole("button", { name: /^Remove / })).toBeNull();
  expect(within(overview).queryByRole("button", { name: /^More for / })).toBeNull();
  expect(screen.getByText(/^No other chart: add one/)).toBeTruthy();                             // the list starts empty
  fireEvent.click(await optionOf(within(overview).getByRole("combobox", { name: "What the overview shows" }), "norm"));
  const norm = await screen.findByRole("region", { name: "Overview: norm · per layer, each run" });  // with an axis: each run's
  expect(await within(norm).findByRole("figure", { name: "norm of lr=1" })).toBeTruthy();
  const fold = within(norm).getByRole("button", { name: "Fold the overview away" });
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(fold);
  expect(within(norm).queryByRole("figure")).toBeNull();
  expect(within(norm).getByRole("button", { name: "Open the overview" }).getAttribute("aria-expanded")).toBe("false");
  // Left for the launch's Analyse page and come back to: as it was left.
  await shown.router.navigate({ to: "/launches/$launch/analysis", params: { launch: SOURCE } });
  await waitFor(() => expect(screen.queryByRole("region", { name: /^Overview: / })).toBeNull());
  shown.router.history.back();
  const again = await screen.findByRole("region", { name: "Overview: norm · per layer, each run" });
  expect(within(again).getByRole("button", { name: "Open the overview" })).toBeTruthy();
});

test("the launch's own tree, nothing picked at first; the runs with an analysed checkpoint picked are shown", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  await resultsPage(answerResults(asked, null, sent), { pick: false });
  const count = () => screen.getByLabelText("How many picked").textContent;
  await waitFor(() => expect(count()).toBe("0 of 3 analysed checkpoints picked"));
  expect(screen.getByText(/^Pick checkpoints on the tree to see their results/).getAttribute("role")).toBe("status");
  expect(screen.queryByRole("region", { name: "Charts" })).toBeNull();
  // lr1/s2 is the launch's, not analysed: its checkpoint is faint and cannot be picked.
  expect(screen.getByRole("img", { name: "lr1/s2 at 2" }).getAttribute("opacity")).toBe("0.35");
  fireEvent.click(screen.getByRole("checkbox", { name: "Pick lr2/s1 at 4" }));
  const table = await numbers();
  expect(rowsOf(table)).toEqual([["lr=2", "0.64(2)"]]);
  expect(count()).toBe("1 of 3 analysed checkpoints picked");
  // Only the analyses of the checkpoint picked are asked for: it is sent in the request's body.
  const values = asked.map((url) => url.pathname).lastIndexOf("/api/v1/presentation/analysis/values");
  expect(sent[values]).toEqual({ method: "POST", body: { checkpoints: [{ launch: SOURCE, experiment: "lr2/s1", iteration: 4, settings: {} }] } });
  expect(sent[asked.findIndex((url) => url.pathname.endsWith("/analysis/quantities"))]!.method).toBe("GET");   // every analysis, for the tree
  fireEvent.click(screen.getByRole("button", { name: "Pick every analysed checkpoint" }));
  await waitFor(() => expect(rowsOf(table)).toEqual([["lr=1", "0.5", "0.71"], ["lr=2", "—", "0.64(2)"]]));
  fireEvent.click(screen.getByRole("treeitem", { name: /^lr 1, / }));                            // a branch: the buttons act on it
  fireEvent.click(screen.getByRole("button", { name: "Clear the picks of lr 1" }));
  await waitFor(() => expect(rowsOf(table)).toEqual([["lr=2", "0.64(2)"]]));
});

test("a quantity with an axis: each run's entries through training, every run at one point, and one entry as numbers", async () => {
  const asked: URL[] = [];
  await resultsPage(answerResults(asked));
  await screen.findByRole("figure", { name: "acc through training" });
  await addChart(TRAINING, "layer (of norm)");                                                 // each run's: the third is norm's layers
  expect(await screen.findByRole("figure", { name: "norm of lr=1" })).toBeTruthy();
  expect(screen.getByRole("figure", { name: "norm of lr=2" })).toBeTruthy();
  await addChart("layer (of norm)", "norm, each layer");
  expect(await screen.findByRole("figure", { name: "norm at 4" })).toBeTruthy();
  expect(asked.some((url) => url.pathname.endsWith("/values") && url.searchParams.get("quantity") === "norm")).toBe(false);   // not every cell
  await addChart(TRAINING, "norm · fc2");
  const table = await numbers("norm", "fc2");
  expect(rowsOf(table)).toEqual([["lr=1", "5", "7.1"], ["lr=2", "—", "6.4(2)"]]);
  expect(asked.find((url) => url.pathname.endsWith("/values") && url.searchParams.get("entry") === "fc2")).toBeTruthy();
});

test("charts: one keeps its own picks while the tree's change, duplicated, moved and removed", async () => {
  await resultsPage(answerResults([]));
  await addChart(TRAINING, "acc");                                                             // a chart of the list's, beside the overview
  const accChart = () => screen.getAllByRole("region", { name: "acc · through training" });
  fireEvent.click(within(within(accChart()[0]!).getByRole("radiogroup", { name: /: shown as$/ })).getByRole("radio", { name: "Numbers" }));
  const table = await within(accChart()[0]!).findByRole("table", { name: "acc: the numbers" });
  const charts = () => within(screen.getByRole("region", { name: "Charts" })).getAllByRole("region").map((chart) => chart.getAttribute("aria-label"))
    .filter((label) => !label!.startsWith("Overview: "));
  const menu = async (chart: HTMLElement, item: string) => {
    fireEvent.click(within(chart).getByRole("button", { name: /^More for / }));
    fireEvent.click(await screen.findByRole("menuitem", { name: item, hidden: true }));
  };
  await menu(accChart()[0]!, "Keep these picks");
  fireEvent.click(screen.getByRole("treeitem", { name: /^lr 1, / }));                            // the tree: lr 1's picks cleared
  fireEvent.click(screen.getByRole("button", { name: "Clear the picks of lr 1" }));
  expect(rowsOf(table)).toEqual([["lr=1", "0.5", "0.71"], ["lr=2", "—", "0.64(2)"]]);          // kept: both still
  expect(within(accChart()[0]!).getByText("keeps its own picks (3 checkpoints of 2 runs), whatever is picked on the tree")).toBeTruthy();
  await menu(accChart()[0]!, "Duplicate");
  expect(charts()).toEqual(["acc · through training", "acc · through training"]);
  fireEvent.click(within(accChart()[1]!).getByRole("button", { name: "Follow the picks" }));
  await waitFor(() => expect(rowsOf(within(accChart()[1]!).getByRole("table"))).toEqual([["lr=2", "0.64(2)"]]));
  await addChart(TRAINING, "layer (of norm)");
  expect(charts()).toEqual(["acc · through training", "acc · through training", "norm · per layer, each run"]);
  await menu(screen.getByRole("region", { name: "norm · per layer, each run" }), "Move up");
  expect(charts()).toEqual(["acc · through training", "norm · per layer, each run", "acc · through training"]);
  fireEvent.click(within(screen.getByRole("region", { name: "norm · per layer, each run" })).getByRole("button", { name: "Remove norm · per layer, each run" }));
  expect(charts()).toEqual(["acc · through training", "acc · through training"]);
});

test("charts in a grid: each resized by its corner, a span and a height at a time; a layout sizes them all", async () => {
  await resultsPage(answerResults([]));
  await addChart(TRAINING, "acc");
  await addChart(TRAINING, "how far acc moved");
  const acc = () => screen.getByRole("region", { name: "acc · through training" });
  const moved = () => screen.getByRole("region", { name: "acc · how far it moved" });
  const span = (chart: HTMLElement) => chart.style.gridColumn;
  const tall = (chart: HTMLElement) => drawnHeightIn(chart);
  expect([span(acc()), span(moved())]).toEqual(["span 6", "span 6"]);                         // the grid: two a row
  await within(acc()).findByRole("figure", { name: "acc through training" });
  const handle = within(acc()).getByRole("button", { name: "Resize acc · through training" });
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
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Charts laid out as" })).getByRole("radio", { name: "Compact" }));
  expect([span(acc()), span(moved()), tall(acc())]).toEqual(["span 4", "span 4", 240]);        // every chart, those resized too
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Charts laid out as" })).getByRole("radio", { name: "List" }));
  expect([span(acc()), span(moved()), tall(acc())]).toEqual(["span 12", "span 12", before]);

  const overview = screen.getByRole("region", { name: /^Overview: / });
  const overviewTall = tall(overview)!;
  fireEvent.keyDown(within(overview).getByRole("button", { name: "Resize the overview" }), { key: "ArrowRight" });
  fireEvent.keyDown(within(overview).getByRole("button", { name: "Resize the overview" }), { key: "ArrowUp" });
  expect([span(overview), tall(overview)]).toEqual(["span 12", Math.ceil(overviewTall / 40) * 40 - 40]);   // always the whole row; only taller or shorter
});

test("runs trained for different lengths are placed by share of training, the tree's dots and the charts alike", async () => {
  const asked: URL[] = [];
  const lengths = { ...MEASURED, runs: MEASURED.runs.map((run, index) => ({ ...run, total_iterations: [4, 8][index]! })) };
  const answer = answerResults(asked, json(lengths));
  // The launch's listing says the same lengths (lr1 4 iterations, lr2 8).
  const listed = { ...SWEEP, experiments: SWEEP.experiments.map((each) => ({ ...each,
    checkpoints: each.checkpoints.map((one) => ({ ...one, total_iterations: each.experiment.startsWith("lr2") ? 8 : 4 })) })) };
  await resultsPage((url) => {
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`) return json(listed);
    if (url.pathname.endsWith("/analysis/values") && url.searchParams.get("along") === "share") {
      asked.push(url);
      return json({ ...VALUES, along: "share", cells: VALUES.cells.map((each) => ({ ...each, at: each.checkpoint / (each.experiment === "lr1/s1" ? 4 : 8) })) });
    }
    return answer(url);
  });
  const table = await numbers();
  const headers = () => within(table).getAllByRole("columnheader").map((each) => each.textContent);
  expect(headers()).toEqual(["run", "50%", "100%"]);
  expect(rowsOf(table)).toEqual([["lr=1", "0.5", "0.71"], ["lr=2", "0.64(2)", "—"]]);
  expect(asked.find((url) => url.pathname.endsWith("/across-checkpoints"))!.searchParams.get("along")).toBe("share");
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Place the checkpoints by" })).getByRole("radio", { name: "training iteration" }));
  await waitFor(() => expect(headers()).toEqual(["run", "2", "4"]));
  expect(asked.at(-1)!.searchParams.get("along")).toBe("iteration");
});

test("runs of different lengths whose analyses do not record them are placed by iteration: share is offered, not chosen", async () => {
  const asked: URL[] = [];
  const answer = answerResults(asked);                                                         // the analyses: no length
  const listed = { ...SWEEP, experiments: SWEEP.experiments.map((each) => ({ ...each,
    checkpoints: each.checkpoints.map((one) => ({ ...one, total_iterations: each.experiment.startsWith("lr2") ? 8 : 4 })) })) };
  await resultsPage((url) => (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints` ? json(listed) : answer(url)));
  const table = await numbers();
  expect(within(table).getAllByRole("columnheader").map((each) => each.textContent)).toEqual(["run", "2", "4"]);
  const placing = asked.filter((url) => url.searchParams.has("along"));                         // the routes that place checkpoints
  expect([placing.length > 0, placing.every((url) => url.searchParams.get("along") === "iteration")]).toEqual([true, true]);
  const share = within(screen.getByRole("radiogroup", { name: "Place the checkpoints by" })).getByRole("radio", { name: "share of training" });
  expect([(share as HTMLInputElement).disabled, (screen.getByRole("radio", { name: "training iteration" }) as HTMLInputElement).checked]).toEqual([true, true]);
  expect(screen.getByText("not by share of training: the analyses do not record how long their runs trained")).toBeTruthy();
});

test("a branch with no analysed checkpoint stays closed: said so, and neither a click, the keys nor Expand all opens it", async () => {
  // Seed 2's runs (lr1/s2 listed, lr3/s2 added) are analysed by none: the tree splits by seed first here.
  const unanalysed = (lr: number, seed: number) => ({ experiment: `lr${lr}/s${seed}`, checkpoints: [checkpoint(2), checkpoint(4)],
    variant: [{ address: { path: ["lr"] }, value: lr }, { address: { path: ["seed"] }, value: seed }] });
  const listed = { ...SWEEP, experiments: [...SWEEP.experiments, unanalysed(3, 1), unanalysed(3, 2)] };
  const answer = answerResults([]);
  await resultsPage((url) => (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints` ? json(listed) : answer(url)));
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

test("along training, a stretch with nothing analysed is folded to a break that says how many places it hides", async () => {
  // lr1/s1 checkpointed on to 12; analysed at 2 and 4 only: 6, 8 and 10 lie between 4 and the end, none analysed.
  const listed = { ...SWEEP, experiments: SWEEP.experiments.map((each) => (each.experiment === "lr1/s1"
    ? { ...each, checkpoints: [2, 4, 6, 8, 10, 12].map(checkpoint) } : each)) };
  const answer = answerResults([]);
  await resultsPage((url) => (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints` ? json(listed) : answer(url)));
  expect(await screen.findByRole("note", { name: "3 places along training with nothing analysed, folded" })).toBeTruthy();
  expect(screen.getAllByRole("note", { name: /with nothing analysed, folded$/ })).toHaveLength(1);
  expect(screen.getByLabelText("How many picked").textContent).toContain("3 of 3 analysed checkpoints picked");   // picking as before
});

test("each line chart colours its lines by a setting of its own: the overview's choice leaves the others as they were", async () => {
  const three = { ...MEASURED, settings: [...MEASURED.settings, { name: "wd", of: "training", values: [0, 1, 2], seed: false },
    { name: "bs", of: "training", values: [8, 16], seed: false }] };
  await resultsPage(answerResults([], json(three)));
  await screen.findByRole("figure", { name: "acc through training" });
  expect(screen.queryByRole("combobox", { name: "Colour lines by" })).toBeNull();               // not the page's any more
  const colour = (chart: string) => screen.getByRole("combobox", { name: `${chart}: colour lines by` }) as HTMLInputElement;
  expect(colour("acc · through training").value).toBe("lr");                                  // the fewest values first
  fireEvent.click(await optionOf(colour("acc · through training"), "wd"));
  await waitFor(() => expect(colour("acc · through training").value).toBe("wd"));
  await addChart(TRAINING, "how far acc moved");
  expect(colour("acc · how far it moved").value).toBe("lr");                                  // a chart of its own
  expect(colour("acc · through training").value).toBe("wd");
  const overview = screen.getByRole("region", { name: /^Overview: / });
  fireEvent.click(within(within(overview).getByRole("radiogroup", { name: /: shown as$/ })).getByRole("radio", { name: "Grid" }));
  expect(within(overview).queryByRole("combobox", { name: /colour lines by$/ })).toBeNull();   // a grid has no lines to colour
});

test("selections: each its own picks and charts, in tabs; a new one picks nothing, a copy starts as its original; renamed and closed", async () => {
  await resultsPage(answerResults([]));
  await addChart(TRAINING, "how far acc moved");
  const tab = (name: string) => within(screen.getByRole("tablist", { name: "Selections" })).getByRole("tab", { name });
  const picked = () => screen.getByLabelText("How many picked").textContent;
  expect(tab("Selection 1").getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("button", { name: "Close this selection" })).toHaveProperty("disabled", true);   // never the last

  fireEvent.click(screen.getByRole("button", { name: "New selection" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "New: nothing picked", hidden: true }));
  expect(tab("Selection 2").getAttribute("aria-selected")).toBe("true");
  expect(picked()).toBe("0 of 3 analysed checkpoints picked");
  expect(screen.getByRole("status").textContent).toMatch(/^Pick checkpoints on the tree/);

  fireEvent.click(tab("Selection 1"));                                                          // as it was left
  expect(picked()).toBe("3 of 3 analysed checkpoints picked");
  expect(screen.getByRole("region", { name: "acc · how far it moved" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "New selection" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "A copy of Selection 1", hidden: true }));
  expect(tab("Selection 1 (copy)").getAttribute("aria-selected")).toBe("true");
  expect(picked()).toBe("3 of 3 analysed checkpoints picked");                                   // its picks and charts, copied
  expect(screen.getByRole("region", { name: "acc · how far it moved" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear the picks" }));                     // its own: the original keeps its
  fireEvent.click(screen.getByRole("button", { name: "Rename this selection" }));
  const name = screen.getByRole("textbox", { name: "Name of this selection" });
  fireEvent.change(name, { target: { value: "lr only" } });
  fireEvent.keyDown(name, { key: "Enter" });
  expect(tab("lr only").getAttribute("aria-selected")).toBe("true");
  fireEvent.click(tab("Selection 1"));
  expect(picked()).toBe("3 of 3 analysed checkpoints picked");

  fireEvent.click(tab("lr only"));
  fireEvent.click(screen.getByRole("button", { name: "Close this selection" }));
  expect(within(screen.getByRole("tablist", { name: "Selections" })).getAllByRole("tab").map((each) => each.textContent)).toEqual(["Selection 1", "Selection 2"]);
});

test("how far a quantity moved, and a single value over two settings, are charts of their own", async () => {
  const asked: URL[] = [];
  const three = { ...MEASURED, settings: [...MEASURED.settings, { name: "wd", of: "training", values: [0, 1], seed: false },
    { name: "bs", of: "training", values: [8, 16], seed: false }] };
  const answer = answerResults(asked, json(three));
  await resultsPage((url) => {
    if (!url.pathname.endsWith("/analysis/over-settings")) return answer(url);
    asked.push(url);
    const [rows, columns] = [url.searchParams.get("rows")!, url.searchParams.get("columns")!];
    return json({
      quantity: "acc", entry: null, field: "mean", role: "sample", repeats: "newest", along: "iteration", at: 4, points: [2, 4], rows, columns,
      cells: { rows: 2, columns: 2, values: [0.5, 0.6, 0.7, null], low: 0.5, high: 0.7, row_axis: rows, column_axis: columns, row_labels: ["a", "b"], column_labels: ["c", "d"] },
      analyses: [1, 1, 1, 0], fixed: {}, averaged: [], notes: [],
    });
  });
  await screen.findByRole("figure", { name: "acc through training" });
  const last = (route: string) => asked.filter((url) => url.pathname.endsWith(`/analysis/${route}`)).at(-1)!.searchParams;

  await addChart(TRAINING, "how far acc moved");
  expect(await screen.findByRole("figure", { name: "how far acc moved" })).toBeTruthy();
  expect(last("change").get("against")).toBe("previous");
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "How far acc moved: measured" })).getByRole("radio", { name: "from the last checkpoint" }));
  await waitFor(() => expect(last("change").get("against")).toBe("final"));

  await addChart("wd", "lr", "acc");                                                          // across, down, the value
  expect(await screen.findByRole("figure", { name: "acc over lr and wd at 4" })).toBeTruthy();
  expect([last("over-settings").get("rows"), last("over-settings").get("columns"), last("over-settings").get("fixed")]).toEqual(["lr", "wd", null]);
  const chart = screen.getByRole("region", { name: "acc · over two settings" });
  expect(within(chart).queryByRole("button", { name: /^More for / })).toBeTruthy();
  fireEvent.click(within(chart).getByRole("button", { name: /^More for / }));
  expect(await screen.findByRole("menuitem", { name: "Duplicate", hidden: true })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Keep these picks", hidden: true })).toBeTruthy();  // of the picks, as every chart
  fireEvent.click(within(chart).getByRole("combobox", { name: "bs: held at" }));
  fireEvent.click(await screen.findByRole("option", { name: "16", hidden: true }));
  await waitFor(() => expect(last("over-settings").get("fixed")).toBe(JSON.stringify({ bs: 16 })));
  const down = within(chart).getByRole("combobox", { name: "Down" });
  fireEvent.click(down);
  await waitFor(() => expect(document.getElementById(down.getAttribute("aria-controls")!)).toBeTruthy());
  fireEvent.click(within(document.getElementById(down.getAttribute("aria-controls")!)!).getByRole("option", { name: "wd", hidden: true }));   // the one across: the two swap
  await waitFor(() => expect([last("over-settings").get("rows"), last("over-settings").get("columns")]).toEqual(["wd", "lr"]));
});

test("a value alone is its spread over the analyses picked, a strip of dots or a histogram; one value over one setting", async () => {
  const asked: URL[] = [];
  const sent: Sent[] = [];
  const answer = answerResults(asked, null, sent);
  await resultsPage((url, how) => {
    const route = url.pathname.slice("/api/v1/presentation/analysis/".length);
    if (route !== "histogram" && route !== "over-settings") return answer(url, how);
    asked.push(url);
    sent.push(how);
    return json(route === "histogram"
      ? { quantity: "acc", entry: null, field: "mean", role: "sample", repeats: "newest", analyses: 3, notes: [],
        histogram: { edges: [0.5, 0.6, 0.71], counts: [1, 2], nonfinite: 0 } }
      : { quantity: "acc", entry: null, field: "mean", role: "sample", repeats: "newest", along: "iteration", at: 4, points: [2, 4], rows: "lr", columns: null,
        cells: { rows: 2, columns: 1, values: [0.71, 0.64], low: 0.64, high: 0.71, row_axis: "lr", column_axis: "", row_labels: ["1", "2"], column_labels: null },
        analyses: [1, 1], fixed: {}, averaged: [], notes: [] });
  });
  await screen.findByRole("figure", { name: "acc through training" });
  const last = (route: string) => asked.map((url) => url.pathname).lastIndexOf(`/api/v1/presentation/analysis/${route}`);
  const picked = (route: string) => (sent[last(route)]!.body as { checkpoints: unknown[] }).checkpoints.length;

  await addChart("acc");                                                                       // nothing up: its spread
  const spread = await screen.findByRole("region", { name: "acc · spread over the analyses" });
  expect(await within(spread).findByRole("figure", { name: "acc (mean over the data) of each analysis picked" })).toBeTruthy();
  expect(picked("values")).toBe(3);
  fireEvent.click(within(spread).getByRole("radio", { name: "Histogram" }));
  expect(await within(spread).findByRole("figure", { name: "acc (mean over the data) of the 3 analyses picked, counted" })).toBeTruthy();
  expect([asked[last("histogram")]!.searchParams.get("bins"), sent[last("histogram")]!.method, picked("histogram")]).toEqual(["20", "POST", 3]);

  await addChart("lr", "acc");                                                                 // one setting across, the value up
  const over = await screen.findByRole("region", { name: "acc · over one setting" });
  expect(await within(over).findByRole("figure", { name: "acc over lr at 4" })).toBeTruthy();
  expect([asked[last("over-settings")]!.searchParams.get("rows"), asked[last("over-settings")]!.searchParams.has("columns")]).toEqual(["lr", false]);
  expect(within(over).getByRole("combobox", { name: "Over" })).toBeTruthy();
});

test("one value against another: a chart of its own, its values and colour chosen on it", async () => {
  const asked: URL[] = [];
  const answer = answerResults(asked);
  await resultsPage((url) => {
    if (!url.pathname.endsWith("/analysis/against")) return answer(url);
    asked.push(url);
    const [x, y, z] = ["x", "y", "z"].map((name) => url.searchParams.get(name));
    return json({
      x, y, z, fields: ["mean", "mean"], repeats: "newest", along: "iteration", notes: ["1 analyses have a value of only some of acc, n: left out"],
      scatter: { x_axis: x, y_axis: y, z_axis: z, x: [0.5, 0.7], y: [4, 4], z: z ? [1, 2] : null, colour_by: url.searchParams.get("colour_by"),
        labels: null, label_order: [], shades: null, recorded: 2, paths: ["lr=1", "lr=1"] },
    });
  });
  await screen.findByRole("figure", { name: "acc through training" });
  const last = () => asked.filter((url) => url.pathname.endsWith("/analysis/against")).at(-1)!.searchParams;
  await addChart("acc", "n");
  expect(await screen.findByRole("figure", { name: "n against acc" })).toBeTruthy();
  expect([last().get("x"), last().get("y"), last().get("z"), last().get("colour_by")]).toEqual(["acc", "n", null, null]);
  expect(screen.getByText("1 analyses have a value of only some of acc, n: left out")).toBeTruthy();
  const chart = screen.getByRole("region", { name: "n against acc" });
  expect(within(chart).queryByRole("combobox", { name: /value of each analysis/ })).toBeNull();        // each value its own
  const pick = async (box: string, option: string) => {
    const select = within(chart).getByRole("combobox", { name: box });
    fireEvent.click(select);
    await waitFor(() => expect(document.getElementById(select.getAttribute("aria-controls")!)).toBeTruthy());
    fireEvent.click(within(document.getElementById(select.getAttribute("aria-controls")!)!).getByRole("option", { name: option, hidden: true }));
  };
  await pick("Colour points by", "lr");
  await waitFor(() => expect(last().get("colour_by")).toBe("lr"));
  await pick("A third", "norm/fc2");
  await waitFor(() => expect(last().get("z")).toBe("norm/fc2"));
  expect(await screen.findByRole("region", { name: "n against acc and norm/fc2" })).toBeTruthy();
});

test("a number opens its side panel: what it says, the run at its other points, its analysis; two marked there are compared", async () => {
  await resultsPage(answerResults([]));
  const table = await numbers();
  fireEvent.click(within(table).getByRole("button", { name: "0.64" }));
  let panel = await screen.findByRole("dialog", { name: "lr=2 at 4" });
  const said = () => within(screen.getByRole("table", { name: "Its numbers" })).getAllByRole("row").map((row) => row.textContent);
  expect(said()).toEqual(expect.arrayContaining(["acc (mean)0.64", "samples counted4", "analysed2 times; the newest is shown"]));
  expect(within(panel).getByText("1 older analysis of this checkpoint, not shown").getAttribute("title")).toBe("eval/test/009");

  fireEvent.click(within(table).getByRole("button", { name: "0.71" }));
  panel = await screen.findByRole("dialog", { name: "lr=1 at 4" });
  expect(within(panel).getByRole("link", { name: "Open its analysis: its logs and recorded data" }).getAttribute("href")).toBe("/launches/eval-1/experiments/eval/test/000");
  fireEvent.click(within(panel).getByRole("button", { name: "Mark as A to compare its recorded data" }));
  const bar = screen.getByRole("group", { name: "Marked to compare" });
  expect(within(bar).getByText("mark another result to compare with")).toBeTruthy();
  expect(rowsOf(table)[0]).toEqual(["lr=1", "0.5", "0.71A"]);                                 // the letter in its cell

  fireEvent.click(within(within(panel).getByRole("group", { name: "The same run at its other points" })).getByRole("button", { name: "2: 0.5" }));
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

test("a launch is analysed when it ends: the builder opens with an analysis run after it", async () => {
  const { router } = await listedTree(answerNone, true);
  fireEvent.click(await within(card()).findByRole("link", { name: "Analyse when it ends" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({ from: ANALYSIS, analyse: SOURCE, afterIt: true });
  expect(router.state.location.search).not.toHaveProperty("picks");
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

test("the checkpoints are read from the host only once their section opens, and again on Refresh", async () => {
  const { asked } = gridFor(`/launches/${SOURCE}`);
  const readings = () => asked.filter((url) => url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`).length;
  const section = await screen.findByRole("button", { name: "Checkpoints" });
  expect(readings()).toBe(0);

  fireEvent.click(section);
  await runsTree();
  expect(readings()).toBe(1);

  fireEvent.click(section);
  fireEvent.click(section);
  expect(readings()).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(readings()).toBe(2));
});

test("the launch page shows its checkpoints, picked and analysed on its analysis page", async () => {
  gridFor(`/launches/${SOURCE}`);
  fireEvent.click(await screen.findByRole("button", { name: "Checkpoints" }));
  await runsTree();
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  expect(screen.getByRole("img", { name: "lr1/s1 at 4" })).toBeTruthy();
  expect(screen.getByText(/1 checkpoint without an iteration cannot be placed/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Analyse these checkpoints" }).getAttribute("href")).toBe(`/launches/${SOURCE}/analysis`);
});

test("an address from before the analysis page opens it, the experiment's newest checkpoint picked", async () => {
  const { router } = gridFor(`/launches/${SOURCE}?analyseExperiment=lr1/s1`);
  await runsTree();
  expect(router.state.location.pathname).toBe(`/launches/${SOURCE}/analysis`);
  const analyse = await within(card()).findByRole("link", { name: "Analyse picked (1)" });
  const search = new URL(analyse.getAttribute("href")!, "http://x").searchParams;
  expect(JSON.parse(search.get("picks")!)).toEqual({ "lr1/s1": [4] });
});

test("opened to analyse an experiment without a listed checkpoint, the page says so and picks nothing", async () => {
  gridFor(`/launches/${SOURCE}/analysis?experiment=lr3/s1`);
  expect(await screen.findByText("lr3/s1 has no complete checkpoint listed here.")).toBeTruthy();
  expect(await within(card()).findByRole("button", { name: "Analyse picked (0)" })).toHaveProperty("disabled", true);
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

test("the checkpoints a rule matches are analysed with the rule kept", async () => {
  const { router } = await listedTree();
  await screen.findByRole("region", { name: "New analysis" });
  expect(within(card()).queryByRole("link", { name: /Analyse matching/ })).toBeNull();     // only with the rule open
  fireEvent.click(screen.getByRole("button", { name: "Pick by rule" }));
  expect(within(card()).queryByRole("link", { name: /Analyse matching/ })).toBeNull();     // no rule given yet
  const rule = screen.getByRole("group", { name: "Pick by rule" });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  fireEvent.click(await within(card()).findByRole("link", { name: "Analyse matching (2)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({ from: ANALYSIS, analyse: SOURCE, rule: { multiple_of: 4 } });
  expect(router.state.location.search).not.toHaveProperty("experiments");
  expect(router.state.location.search).not.toHaveProperty("picks");
});

test("the numbers of 230 runs at 40 checkpoints draw those in view", async () => {
  const at = Array.from({ length: 40 }, (_, k) => (k + 1) * 100);
  const runs = Array.from({ length: 230 }, (_, index) => ({ launch: SOURCE, experiment: `cpu/${String(index).padStart(3, "0")}`, settings: { lr: index }, checkpoints: at, analysed_with: [], total_iterations: null }));
  const listed = { ...SWEEP, experiments: runs.map((run) => ({ experiment: run.experiment, variant: [{ address: { path: ["lr"] }, value: run.settings.lr }],
    checkpoints: at.map((iteration) => ({ ...checkpoint(iteration), total_iterations: 4000 })) })) };
  const many: Model<"AnalysisQuantitiesView"> = { ...MEASURED, runs, settings: [{ name: "lr", of: "training", values: runs.map((_, index) => index), seed: false }] };
  const cells = runs.flatMap((run, index) => Array.from({ length: 40 }, (_, k) => resultCell(run.experiment, (k + 1) * 100, index + k / 100)));
  await resultsPage((url) => {
    if (url.pathname.endsWith("/analysis/quantities")) return json(many);
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`) return json(listed);
    if (url.pathname.endsWith("/analysis/values")) return json({ ...VALUES, cells });
    return answerResults([])(url);
  });
  const table = await numbers();
  expect(within(table).getByRole("button", { name: "Sort by the values at 100" })).toBeTruthy();
  expect(within(table).queryByRole("button", { name: "Sort by the values at 4000" })).toBeNull();   // out of view
  expect(within(table).getAllByRole("row").length).toBeLessThan(60);
  expect(rowsOf(table)[0]![0]).toBe("lr=0");
});
