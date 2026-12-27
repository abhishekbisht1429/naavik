import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { event, fakeBridge, json, liveEventStream, message, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { analysisPrepared, launchBoxAnswer } from "./analysisBoxForTests";
import { withSettings } from "./listedForTests";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const SOURCE = "train-20261129T090000Z-0123456789ab";
const PROBE = "campaigns/vit/sessions/analysis/probe.yaml";
const ATTENTION = "configs/attention.yaml";
const GONE = "configs/gone.yaml";

function checkpoint(iteration: number | null): Model<"CheckpointView"> {
  return { path: `/runs/iteration_${String(iteration)}`, iteration, total_iterations: 4, created_at: null };
}

const SWEEP: Model<"MissionCheckpointsView"> = {
  warnings: [],
  mission: SOURCE,
  where: "on cluster (read-only)",
  experiments: [
    withSettings({ experiment: "lr1/s1", variant: [{ address: { path: ["lr"] }, value: 1 }], checkpoints: [checkpoint(2), checkpoint(4)] }),
    withSettings({ experiment: "lr2/s1", variant: [{ address: { path: ["lr"] }, value: 2 }], checkpoints: [checkpoint(2), checkpoint(4)] }),
  ],
};

function status(active = false, experiments: Model<"ExperimentState">[] = []) {
  return {
    warnings: [],
    mission: { mission: SOURCE, created: null, host: null, launched_with_host: "cluster", batch_dir: null, description: "lr sweep",
               experiment_count: 2, status: "completed", state: active ? "running" : "completed", active, error: null, origin: "local",
               submitted_from: null, now: null, problem: null, attempts: [], campaign: "vit", launched_file: null,
               mission_file_version: null, number: null, version_number: null, source_missions: [] },
    host: { transport: "ssh", name: "cluster" },
    problem: null,
    experiments,
    steps: [],
  };
}

/** A run as the launch's status has it. */
function row(name: string, state: string, detail = ""): Model<"ExperimentState"> {
  const lr = Number(name.slice(2, 3));
  return { name, values: "", variant: [{ address: { path: ["lr"] }, value: lr }], settings: [{ label: "lr", value: lr }], state, detail, attempt: 1,
    live: false, in_queue: false, waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: null };
}

function analysed(id: string, experiment: string, iteration: number, file: string | null, mission = "eval-1", acc = 0.5): Model<"SummaryView">["sessions"][number] {
  return {
    session_id: id, group: null, hyperparameters: {},
    metrics: { acc: { tag: "acc", last: acc, last_step: 1, best: acc, best_step: 1, mean_last_n: null, points: 1, rewritten: 0, nonfinite: 0, duration_s: 1 } },
    record: {
      session_dir: `/repo/hpc-results/${mission}/tasks/${id}`, task: id, variant: {}, extensions: 0, writers: [], attempts: [], rewritten: {},
      problems: [], code: null, config_file: file, note: null,
      source: { mission: SOURCE, experiment, iteration, checkpoint: `/runs/${experiment}/${iteration}` },
    },
  };
}

const SUMMARY: Model<"SummaryView"> = {
  metrics: [{ tag: "acc", direction: null }], last_n: null, fields: ["last", "best"],
  columns: [], groups: null, seed_keys: [], shared: {}, unknown_config_sessions: [], ignored_keys: [], sort: null, problems: [],
  not_here: [], tensorboard_command: null,
  sources: [{ mission: "eval-1", path: "/repo/hpc-results/eval-1", fetched: true, host: null, fetched_at: null }],
  sessions: [
    analysed("eval/probe/000", "lr1/s1", 4, PROBE),
    analysed("eval/probe/001", "lr2/s1", 4, PROBE),
    analysed("eval/gone/000", "lr1/s1", 2, GONE),
    // Names no file: its launch's one session file is the analysis.
    analysed("eval/attention/000", "lr2/s1", 4, null),
  ],
};

const NONE = { items: [], next_cursor: null, unreachable_hosts: [], warnings: [] };

const PREVIEWED = {
  warnings: [],
  experiments: [{ name: "analysis/at/000", group: "analysis", experiment: "at", variant: [], config_file: null, source: null }],
  problems: [],
};

interface Options {
  /** The launches analysing it (none: never analysed). */
  analyses?: { mission: string; one_session_file: string | null }[];
  preview?: (body: Record<string, unknown>) => unknown;
  active?: boolean;
  summary?: Model<"SummaryView">;
  /** How the summary is answered, when not with `summary` whatever is asked. */
  summarized?: (url: URL) => Response;
  /** The analyses still queued or running, each time they are looked up (none by default). */
  pending?: () => { mission: string }[];
  /** The analysis presentations (`/presentation/analysis/...`) answered. */
  presented?: (url: URL) => Response | undefined;
  /** The launch's progress stream (none: not found). */
  progress?: () => Response;
  /** Its checkpoint listing, each time it is read (the sweep's by default); "pending": never answered; "missing": not found. */
  listing?: (() => Model<"MissionCheckpointsView">) | "pending" | "missing";
  /** Its runs, as its status has them (none by default). */
  rows?: Model<"ExperimentState">[];
}

function renderAt(path: string, { analyses = [], preview = () => PREVIEWED, active = false, summary = SUMMARY, presented = () => undefined,
  progress, listing = () => SWEEP, rows = [],
  summarized = () => json(summary), pending = () => [] }: Options = {}) {
  const bridge = fakeBridge((url: URL, sent: Sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname.startsWith("/api/v1/configs/") || url.pathname.startsWith("/api/v1/launch-defaults/")
      || url.pathname === "/api/v1/session-edits/launch-check" || url.pathname === "/api/v1/operations/launch/prepare") {
      return launchBoxAnswer(url);
    }
    if (url.pathname.startsWith("/api/v1/presentation/analysis/")) return presented(url);
    // The overview, acc through training: lines (the core's check of its picks).
    if (url.pathname === "/api/v1/presentation/chart-check") {
      return json({ complete: true, form: "lines", keep: ["place along training"], reason: null, offers: [],
        measures: [{ quantity: "acc", field: null, entry: null, change: null, distance: "l2", name: "acc" }] });
    }
    if (url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true") return json({ ...NONE, items: pending() });
    if (url.pathname === "/api/v1/missions") return json({ ...NONE, items: analyses });
    if (url.pathname === "/api/v1/comparisons/summary") return summarized(url);
    if (url.pathname === `/api/v1/missions/${SOURCE}`) return json(status(active, rows));
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`) {
      return listing === "pending" ? new Promise<Response>(() => undefined) : listing === "missing" ? undefined : json(listing());
    }
    if (url.pathname === `/api/v1/missions/${SOURCE}/progress/events` && progress) return progress();
    if (url.pathname === "/api/v1/campaigns") {
      return json([{ name: "vit", description: "", folder: "campaigns/vit", problem: null, sessions: [], missions: [] }]);
    }
    if (url.pathname === "/api/v1/configs") {
      return json([
        { path: "configs/train.yaml", problem: null, session_type: "training" },
        { path: ATTENTION, problem: null, session_type: "analysis" },
        { path: PROBE, problem: null, session_type: "analysis" },
      ]);
    }
    if (url.pathname === "/api/v1/hosts") {
      return json({ warnings: [], items: [{ name: "cluster", transport: "ssh", scheduler: "slurm", problem: null }] });
    }
    if (url.pathname === "/api/v1/mission-draft/analysis" || url.pathname === "/api/v1/mission-draft/analysis-by-rule") {
      return json({ format_version: 1, name: "analysis", base: { config_file: (sent.body as { session_file: string }).session_file }, jobs: {} });
    }
    if (url.pathname === "/api/v1/mission-files/preview") return json(preview(sent.body as Record<string, unknown>));
    const ranFile = url.pathname.match(/^\/api\/v1\/missions\/([^/]+)\/mission-file$/);
    if (ranFile) {
      return json({ launch: ranFile[1], path: "missions/probe.yaml", commit: "c9bc1aca41a7", version: "v1", text: "base: {}\n", problem: null,
        generated_from: PROBE, generated_mission_file: `name: ${ranFile[1]} as it ran\n` });
    }
    return undefined;
  });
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
  return { router, sent: bridge.sent };
}

const ANALYSED = { analyses: [{ mission: "eval-1", one_session_file: ATTENTION }] };
const box = (name: string) => screen.getByRole("checkbox", { name });
/** The analyses a checkpoint says analysed it (its hover text), or null. */
const analysedBy = (name: string) => box(name).querySelector("title")?.textContent?.match(/analysed by (.*)/)?.[1] ?? null;
/** The new analysis's part of the page, and its session file picked. */
const newAnalysis = () => screen.getByRole("region", { name: "New analysis" });
async function pickFile(file: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "Analysis session file" }));
  fireEvent.click(await screen.findByRole("option", { name: file, hidden: true }));
}
const ranCard = (launch: string) => screen.getByRole("region", { name: `Analysis launch ${launch}` });

test("a launch's page shows its runs as a tree in its run phase; the address of the analysis page it replaced leads there", async () => {
  const { router } = renderAt(`/launches/${SOURCE}/analysis`);
  await waitFor(() => expect(router.state.location.pathname).toBe(`/launches/${SOURCE}`));
  const tree = await screen.findByRole("tree");
  expect(tree.closest("[data-mission-phase='run']")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Analyse this launch" })).toBeNull();
  expect((await screen.findByRole("region", { name: "New analysis" })).closest("[data-mission-phase='run']")).toBeTruthy();
});

test("its runs are on the tree, each linked to its page saying on hover how it stands, while its checkpoints are listed", async () => {
  renderAt(`/launches/${SOURCE}`, { rows: [row("lr1/s1", "running"), row("lr2/s1", "failed (exit 1)", "RuntimeError: boom")], listing: "pending" });
  const link = await screen.findByRole("link", { name: "Open experiment lr2/s1" });
  expect(link.getAttribute("href")).toBe(`/launches/${SOURCE}/experiments/lr2/s1`);
  expect(screen.getByText(/Listing the checkpoints/)).toBeTruthy();
  expect(screen.getByRole("img", { name: "lr1/s1: running" })).toBeTruthy();                 // its status, in its column
  expect(screen.getByRole("button", { name: `Star ${SOURCE} lr1/s1` })).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();                                         // nothing to select until listed
  fireEvent.mouseEnter(link);
  expect(await screen.findByText("failed (exit 1), attempt 1")).toBeTruthy();
  expect(screen.getByText("RuntimeError: boom")).toBeTruthy();
});

test("when its checkpoints cannot be listed, it says why and its runs are on the tree without them", async () => {
  renderAt(`/launches/${SOURCE}`, { rows: [row("lr1/s1", "done")], listing: "missing" });
  expect(await screen.findByText(/Its checkpoints could not be listed/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open experiment lr1/s1" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "lr1/s1: completed" })).toBeTruthy();
});

test("each checkpoint says what analysed it; each analysis run is a card, newest first, saying what it analysed", async () => {
  renderAt(`/launches/${SOURCE}`, { analyses: [{ mission: "eval-2", one_session_file: PROBE }, ...ANALYSED.analyses] });
  await screen.findByRole("tree");
  await waitFor(() => expect(analysedBy("Select lr2/s1 at 4")).toBe(`${PROBE}, ${ATTENTION}`));
  expect([analysedBy("Select lr1/s1 at 4"), analysedBy("Select lr1/s1 at 2")]).toEqual([PROBE, GONE]);
  const cards = screen.getAllByRole("region", { name: /^Analysis launch / }).map((item) => item.getAttribute("aria-label"));
  expect(cards).toEqual(["Analysis launch eval-2", "Analysis launch eval-1"]);                // as listed: newest first
  const ran = ranCard("eval-1");
  await waitFor(() => expect(within(ran).getByText("Analysed 3 checkpoints of 2 runs.")).toBeTruthy());
  // Every file its results name (one no longer in the repository too), each with its own results.
  expect(within(ran).getAllByRole("link", { name: /^View results of / }).map((link) => link.textContent))
    .toEqual([`View results of ${PROBE}`, `View results of ${ATTENTION}`, `View results of ${GONE}`]);
  // Not run yet: its one session file, no results to view.
  expect(within(ranCard("eval-2")).getByText(PROBE)).toBeTruthy();
  expect(within(ranCard("eval-2")).getByText("No results yet.")).toBeTruthy();
  expect(within(ranCard("eval-2")).queryByRole("link", { name: /View results/ })).toBeNull();
});

test("an analysis run's card shows the mission file as it ran, read only when opened", async () => {
  const { sent } = renderAt(`/launches/${SOURCE}`, ANALYSED);
  const ran = await screen.findByRole("region", { name: "Analysis launch eval-1" });
  const read = () => sent.filter((item) => item.url.pathname === "/api/v1/missions/eval-1/mission-file").length;
  expect(read()).toBe(0);
  const details = within(ran).getByText("Mission YAML as it ran").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect(await within(ran).findByText(/name: eval-1 as it ran/)).toBeTruthy();
  expect(read()).toBe(1);
});

test("a new analysis is made with a session file picked from the repository's analysis files, the launch's campaign's first", async () => {
  renderAt(`/launches/${SOURCE}`, ANALYSED);
  await screen.findByRole("tree");
  const picker = await screen.findByRole("combobox", { name: "Analysis session file" });
  await waitFor(() => expect((picker as HTMLInputElement).value).toBe(PROBE));
  expect(within(newAnalysis()).getByText("vit")).toBeTruthy();                                 // its campaign
  expect(within(newAnalysis()).getByText("Analysed 2 checkpoints with it before, in 1 launch.")).toBeTruthy();
  fireEvent.click(picker);
  // Only analysis session files the repository has now: not the training one, not the one gone.
  expect((await screen.findAllByRole("option", { hidden: true })).map((option) => option.textContent)).toEqual([PROBE, ATTENTION]);
});

test("never analysed, there are no cards of analyses run and no checkpoint says it was analysed", async () => {
  renderAt(`/launches/${SOURCE}`);
  await screen.findByRole("tree");
  expect(await screen.findByText(/No analysis of these checkpoints found/)).toBeTruthy();
  expect(screen.queryAllByRole("region", { name: /^Analysis launch / })).toEqual([]);
  expect(await within(await screen.findByRole("region", { name: "New analysis" })).findByText("Not analysed with yet.")).toBeTruthy();
  expect(screen.getAllByRole("checkbox").map((dot) => analysedBy(dot.getAttribute("aria-label")!))).toEqual([null, null, null, null]);
});

test("the new analysis is checked against the selected checkpoints as a launch would be, on the launch's host", async () => {
  const { sent } = renderAt(`/launches/${SOURCE}`, ANALYSED);
  await screen.findByRole("tree");
  const first = await screen.findByRole("region", { name: "New analysis" });
  expect(await within(first).findByText(/Select checkpoints \(or select by rule\)/)).toBeTruthy();
  fireEvent.click(box("Select lr1/s1 at 4"));
  fireEvent.click(box("Select lr1/s1 at 2"));
  expect(await within(first).findByText("Would launch 1 experiment on cluster.", {}, { timeout: 3000 })).toBeTruthy();
  const drafted = sent.filter((item) => item.url.pathname === "/api/v1/mission-draft/analysis").at(-1);
  expect(drafted?.body).toEqual({ session_file: PROBE, mission: SOURCE, picks: { "lr1/s1": [2, 4] } });
  const previews = () => sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").map((item) => item.body as Record<string, unknown>);
  expect(previews().at(-1)).toMatchObject({ host: "cluster", code_from: "working_tree", });
  expect(previews().at(-1)?.path).toMatch(/^campaigns\/vit\/missions\/launch-analysis\/analysis-train-\d{8}T\d{6}Z\.yaml$/);
  expect(within(first).getByText("Analysed 2 checkpoints with it before, in 1 launch; 1 of the 2 selected.")).toBeTruthy();

  // Another file picked: it is the one checked now, where a mission of its file goes previewed.
  await pickFile(ATTENTION);
  await waitFor(() => expect(previews().at(-1)?.path).toMatch(/^missions\/launch-analysis\/analysis-train-\d{8}T\d{6}Z\.yaml$/), { timeout: 3000 });
  expect(await within(newAnalysis()).findByText("Would launch 1 experiment on cluster.", {}, { timeout: 3000 })).toBeTruthy();
});

test("the new analysis's file's checkpoints are lit among the runs' checkpoints", async () => {
  renderAt(`/launches/${SOURCE}`, ANALYSED);
  const tree = (await screen.findByRole("tree")).closest("svg")!;
  await screen.findByRole("region", { name: "New analysis" });
  const lit = () => [...tree.querySelectorAll("[data-lit]")].map((dot) => dot.getAttribute("aria-label")).sort();
  await waitFor(() => expect(lit()).toEqual(["Select lr1/s1 at 4", "Select lr2/s1 at 4"]));         // the probe's, picked first
  await pickFile(ATTENTION);
  await waitFor(() => expect(lit()).toEqual(["Select lr2/s1 at 4"]));
});

test("a check that finds problems says them; those that block only a launch of uncommitted files are left out", async () => {
  renderAt(`/launches/${SOURCE}`, {
    ...ANALYSED,
    preview: () => ({ warnings: [], experiments: [], problems: [
      { message: "cpu/seeds/000 has no checkpoint at 4", kind: "invalid", location: null },
      { message: "the session file is not committed", kind: "launch_only", location: null },
    ] }),
  });
  await screen.findByRole("tree");
  fireEvent.click(box("Select lr2/s1 at 4"));
  const first = await screen.findByRole("region", { name: "New analysis" });
  expect(await within(first).findByText("Would not launch on cluster: 1 problem.", {}, { timeout: 3000 })).toBeTruthy();
  expect(within(first).getByText("cpu/seeds/000 has no checkpoint at 4")).toBeTruthy();
  expect(within(first).queryByText("the session file is not committed")).toBeNull();
});

test("a card's check leaves out how it is launched, and says a problem of many experiments once, at most five", async () => {
  const each = (count: number, message: string) => Array.from({ length: count }, (_, index) =>
    ({ message: `run/at-2-4/${String(index).padStart(3, "0")}: ${message}`, kind: "other", location: null }));
  renderAt(`/launches/${SOURCE}`, {
    ...ANALYSED,
    preview: () => ({ warnings: [], experiments: [], problems: [
      ...each(19, "session_config.device is 'cuda' but the group requests no GPUs").map((problem) => ({ ...problem, kind: "launch_setting" })),
      ...each(3, "the checkpoint has no model"),
      ...["a", "b", "c", "d", "e"].map((name) => ({ message: `problem ${name}`, kind: "invalid_value", location: null })),
    ] }),
  });
  await screen.findByRole("tree");
  fireEvent.click(box("Select lr2/s1 at 4"));
  const first = await screen.findByRole("region", { name: "New analysis" });
  expect(await within(first).findByText("Would not launch on cluster: 6 problems.", {}, { timeout: 3000 })).toBeTruthy();
  expect(within(first).queryByText(/requests no GPUs/)).toBeNull();
  expect(within(first).getByText("3 experiments: the checkpoint has no model")).toBeTruthy();
  expect(within(first).getAllByRole("listitem").filter((item) => /^problem /.test(item.textContent ?? "")).length).toBe(4);
  expect(within(first).getByText(/and 1 more/)).toBeTruthy();
});

test("with nothing picked, a rule's checkpoints are checked, and the analysis starts with the file picked", async () => {
  const { router, sent } = renderAt(`/launches/${SOURCE}`, ANALYSED);
  await screen.findByRole("tree");
  fireEvent.click(screen.getByRole("button", { name: "Select by rule" }));
  const rule = await screen.findByRole("group", { name: "Select by rule" });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  const first = await screen.findByRole("region", { name: "New analysis" });
  expect(await within(first).findByText("Would launch 1 experiment on cluster.", {}, { timeout: 3000 })).toBeTruthy();
  expect(sent.filter((item) => item.url.pathname === "/api/v1/mission-draft/analysis-by-rule").at(-1)?.body)
    .toEqual({ session_file: PROBE, mission: SOURCE, rule: { multiple_of: 4 }, experiments: [] });

  await pickFile(ATTENTION);
  const { asked } = await analysisPrepared(within(newAnalysis()).getByRole("button", { name: "Analyse matching (2)" }), sent);
  // A launch of the picked file's own mission, on the host the launch ran on unless another is chosen.
  expect(asked).toMatchObject({ edit: { base_file: ATTENTION }, analysed: { mission: SOURCE, rule: { multiple_of: 4 } }, host: "cluster" });
  expect(router.state.location.pathname).toBe(`/launches/${SOURCE}`);
});

test("opened from an experiment, its newest checkpoint is picked; analysing when the launch ends is offered while it runs", async () => {
  const { sent } = renderAt(`/launches/${SOURCE}/analysis?experiment=lr2/s1`, { active: true });
  await screen.findByRole("tree");
  expect(box("Select lr2/s1 at 4").getAttribute("aria-checked")).toBe("true");
  expect(screen.getByLabelText("Selected").textContent).toBe("1 checkpoint selected");
  const probe = await screen.findByRole("region", { name: "New analysis" });
  expect(within(probe).getByRole("button", { name: "Analyse when it ends" })).toBeTruthy();
  const analyse = await within(probe).findByRole("button", { name: "Analyse selected checkpoints (1)" });
  expect((await analysisPrepared(analyse, sent)).asked.analysed).toEqual({ mission: SOURCE, picks: { "lr2/s1": [4] } });
});

test("an ended launch is not offered an analysis when it ends", async () => {
  renderAt(`/launches/${SOURCE}`);
  const probe = await screen.findByRole("region", { name: "New analysis" });
  expect(within(probe).queryByRole("link", { name: "Analyse when it ends" })).toBeNull();
  expect(within(probe).queryByRole("button", { name: "Analyse when it ends" })).toBeNull();
});

const TWICE: Model<"SummaryView"> = {
  ...SUMMARY,
  sources: ["eval-1", "eval-2"].map((mission) => ({ mission, path: `/repo/hpc-results/${mission}`, fetched: true, host: null, fetched_at: null })),
  sessions: [
    analysed("eval/probe/000", "lr1/s1", 4, PROBE, "eval-1", 0.5),
    analysed("eval/probe/001", "lr2/s1", 4, PROBE, "eval-1", 0.6),
    analysed("eval/again/000", "lr1/s1", 4, PROBE, "eval-2", 0.9),
    analysed("eval/other/000", "lr1/s1", 2, ATTENTION, "eval-2", 0.1),
  ],
};
const TWO = { analyses: [{ mission: "eval-2", one_session_file: null }, { mission: "eval-1", one_session_file: null }], summary: TWICE };
const results = `/launches/${SOURCE}/analysis/results?file=${encodeURIComponent(PROBE)}`;

const acc = (launch: string, experiment: string, value: number, settings: Record<string, unknown> = {}): Model<"AnalysisCellView"> => ({
  analysis: PROBE, settings, launch: SOURCE, experiment, checkpoint: 4, entry: null, session_id: `${launch}:${experiment}`, repeats: 1, value,
  samples: 1, nonfinite: 0, missing_weight: 0, mean: value, deviation: null, low: value, high: value, file: PROBE, analysis_launch: launch,
  analysis_experiment: `eval/probe/${experiment}`, others: [], at: 4,
});

/** `eval-1` and `eval-2` ran `PROBE` on lr1/s1 at 4 (eval-2 again, later: newest), eval-1 on lr2/s1 too; `cells` what each launch
 * chosen finds (the core keeps the newest of a checkpoint). */
function probed(asked: URL[] = [], { cells = (missions: string[]) => missions.includes("eval-2")
  ? [acc("eval-2", "lr1/s1", 0.9), acc("eval-1", "lr2/s1", 0.6)] : [acc("eval-1", "lr1/s1", 0.5), acc("eval-1", "lr2/s1", 0.6)],
settings = [] as Model<"AnalysisSettingView">[] | ((missions: string[]) => Model<"AnalysisSettingView">[]) } = {}) {
  return (url: URL) => {
    asked.push(url);
    const missions = url.searchParams.getAll("mission");
    if (url.searchParams.get("analysis") !== PROBE) {
      return json({ code: "invalid", message: `no analysis ran ${url.searchParams.get("analysis")}; they ran: ${PROBE}`, problems: [] }, 422);
    }
    if (url.pathname.endsWith("/quantities")) {
      // Each run says the analysis settings it was analysed with, as its cells have them.
      const analysedWith = (experiment: string) => [...new Map(cells(missions).filter((cell) => cell.experiment === experiment)
        .map((cell) => [JSON.stringify(cell.settings), { settings: cell.settings, checkpoints: [cell.checkpoint] }])).values()];
      return json({
        analysis: PROBE, launches: ["eval-1", "eval-2"].filter((each) => missions.includes(each)), notes: [],
        quantities: [{ name: "acc", kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean"], weight: null, weighs: [], analyses: 3, axes: [], combine: "mean", combine_source: "config", combines: ["mean", "sum", "min", "max", "last", "concat"], sample_axis: null, batches: 3, session_file: PROBE }],
        runs: [{ launch: SOURCE, experiment: "lr1/s1", settings: { lr: 1 }, checkpoints: [4], analysed_with: analysedWith("lr1/s1"), total_iterations: 4 },
          { launch: SOURCE, experiment: "lr2/s1", settings: { lr: 2 }, checkpoints: [4], analysed_with: analysedWith("lr2/s1"), total_iterations: 4 }],
        settings: [{ name: "lr", of: "training", values: [1, 2], seed: false }, ...(typeof settings === "function" ? settings(missions) : settings)],
      });
    }
    if (url.pathname.endsWith("/values")) {
      return json({ quantity: "acc", field: "mean", role: "sample", repeats: "newest", axis: null, cells: cells(missions), notes: [], along: "iteration" });
    }
    if (url.pathname.endsWith("/chart-fields")) {
      return json({ fields: [{ name: "place along training", kind: "coordinate", of: "place", ordered: true, values: [], axes: [], fields: [] },
        { name: "acc", kind: "measure", of: "value", ordered: false, values: [], axes: [], fields: ["mean"], combine: "mean" }] });
    }
    return json({ measures: [], keep: [], coordinates: [], series: [], ranges: [], bins: null, along: "iteration", repeats: "newest", notes: [] });
  };
}

/** The overview of acc through training, shown as its numbers (every analysed checkpoint picked when none is). */
async function numbers() {
  const pickEvery = await screen.findByRole("button", { name: "Select all analysed" });
  if (/^0 of /.test(screen.getByLabelText("How many selected").textContent ?? "")) fireEvent.click(pickEvery);
  const chart = await screen.findByRole("region", { name: "Overview: acc vs iteration" });
  const table = within(chart).queryByRole("table", { name: "acc: table" });
  if (table) return table;
  fireEvent.click(within(await within(chart).findByRole("radiogroup", { name: /: view$/ })).getByRole("radio", { name: "Table" }));
  return within(chart).findByRole("table", { name: "acc: table" });
}
const valuesShown = (table: HTMLElement) => within(table).getAllByTitle("More of this number").map((each) => each.textContent);

test("a file's analyses open their results together: each run's value of the newest analysis, from every launch that analysed with it", async () => {
  const asked: URL[] = [];
  const { router } = renderAt(`/launches/${SOURCE}`, { ...TWO, presented: probed(asked) });
  fireEvent.click(await within(await screen.findByRole("region", { name: "New analysis" })).findByRole("link", { name: "View the results of its 2 analyses together" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/launches/${SOURCE}/analysis/results`));
  expect(router.state.location.search).toEqual({ file: PROBE });
  expect(await screen.findByRole("heading", { name: `Analysis results · ${PROBE}` })).toBeTruthy();
  await waitFor(async () => expect(valuesShown(await numbers())).toEqual(["0.9", "0.6"]));     // lr1/s1 at 4: eval-2's, the newer
  // Each analysis together is named, linked to its own page.
  const together = screen.getByLabelText("Analyses shown");
  expect(within(together).getByText("2 analyses with this file, together:")).toBeTruthy();
  expect(within(together).getAllByRole("link").map((link) => link.textContent)).toEqual(["eval-2", "eval-1"]);
  const measured = asked.find((url) => url.pathname.endsWith("/quantities"))!;
  expect([measured.searchParams.getAll("mission"), measured.searchParams.get("analysis")]).toEqual([["eval-2", "eval-1"], PROBE]);
});

test("an analysis launch's card opens that launch's own page for its results", async () => {
  // Launches the listing says are analyses: their own pages show their results.
  const analyses = TWO.analyses.map((each) => ({ ...each, kind: "analysis" }));
  renderAt(`/launches/${SOURCE}`, { ...TWO, analyses, presented: probed() });
  const ran = await screen.findByRole("region", { name: "Analysis launch eval-1" });
  expect((await within(ran).findByRole("link", { name: "View results" })).getAttribute("href")).toBe("/launches/eval-1");
});

test("an analysis run's card opens its own results page; from it, the file's other analyses together, and back", async () => {
  const { router } = renderAt(`/launches/${SOURCE}`, { ...TWO, presented: probed() });
  const ran = await screen.findByRole("region", { name: "Analysis launch eval-1" });
  fireEvent.click(await within(ran).findByRole("link", { name: "View results" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ file: PROBE, launches: ["eval-1"] }));
  expect(await screen.findByRole("heading", { name: "Analysis results · eval-1" })).toBeTruthy();
  await waitFor(async () => expect(valuesShown(await numbers())).toEqual(["0.5", "0.6"]));     // its own: not eval-2's newer one
  expect(screen.queryByText(/analyses with this file, together/)).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Show together with the 1 other analysis with this file" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ file: PROBE }));
  await waitFor(async () => expect(valuesShown(await numbers())).toEqual(["0.9", "0.6"]));
  fireEvent.click(within(screen.getByLabelText("Analyses shown")).getByRole("link", { name: "eval-2" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ file: PROBE, launches: ["eval-2"] }));
  // Each a page of its own: back goes through them.
  router.history.back();
  await waitFor(() => expect(router.state.location.search).toEqual({ file: PROBE }));
  router.history.back();
  await waitFor(() => expect(router.state.location.search).toEqual({ file: PROBE, launches: ["eval-1"] }));
});

test("the results open on the Comparisons page as the launches of that analysis", async () => {
  renderAt(results, { ...TWO, presented: probed() });
  const link = await screen.findByRole("link", { name: "Open these launches in Comparisons" });
  const search = new URL(link.getAttribute("href")!, "http://x").searchParams;
  expect(JSON.parse(search.get("mission")!)).toEqual(["eval-2", "eval-1"]);
});

test("an analysis this launch has no results of says so", async () => {
  renderAt(`/launches/${SOURCE}/analysis/results?file=configs/never.yaml`, { ...TWO, presented: probed() });
  expect(await screen.findByText(/No results of this analysis for this launch yet/)).toBeTruthy();
});

test("analyses run with different settings are branches under the run: one picked shows it, the other picked too, both", async () => {
  const split = [{ name: "data.split", of: "analysis", values: ["test", "val"], seed: false }];
  renderAt(results, { ...TWO, presented: probed([], {
    settings: split, cells: () => [acc("eval-2", "lr1/s1", 0.9, { "data.split": "test" }), acc("eval-1", "lr1/s1", 0.5, { "data.split": "val" })],
  }) });
  expect(await screen.findByRole("treeitem", { name: /^analysis: split test/ })).toBeTruthy();
  expect(screen.getByRole("treeitem", { name: /^analysis: split val/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select lr1/s1 · split=test at 4" }));
  await waitFor(async () => expect(valuesShown(await numbers())).toEqual(["0.9"]));            // not the val one
  fireEvent.click(screen.getByRole("checkbox", { name: "Select lr1/s1 · split=val at 4" }));
  // Both shown: a row each, named by the analysis's setting.
  await waitFor(async () => expect(within(await numbers()).getAllByRole("row").slice(1).map((row) => row.firstElementChild!.textContent))
    .toEqual(["split=test · lr=1", "split=val · lr=1"]));
});

test("an analysis's own page offers only its own settings, not those of the file's other analyses", async () => {
  const split = (missions: string[]) => [{ name: "data.split", of: "analysis", values: missions.includes("eval-2") ? ["test", "val"] : ["val"], seed: false }];
  renderAt(results, { ...TWO, presented: probed([], {
    settings: split, cells: (missions) => missions.includes("eval-2")
      ? [acc("eval-2", "lr1/s1", 0.9, { "data.split": "test" }), acc("eval-1", "lr1/s1", 0.5, { "data.split": "val" })]
      : [acc("eval-1", "lr1/s1", 0.5, { "data.split": "val" })],
  }) });
  expect(await screen.findByRole("treeitem", { name: /^analysis: split test/ })).toBeTruthy();
  fireEvent.click(within(screen.getByLabelText("Analyses shown")).getByRole("link", { name: "eval-1" }));
  // eval-1 ran only on val: no branch for it, and its own result shows.
  await waitFor(() => expect(screen.queryByRole("treeitem", { name: /^analysis: split/ })).toBeNull());
  await waitFor(async () => expect(valuesShown(await numbers())).toEqual(["0.5"]));
});

test("the run tree is as it was left when come back to: the selection, the file picked, what of the tree is open", async () => {
  const { router } = renderAt(`/launches/${SOURCE}`, { ...ANALYSED, presented: probed() });
  await screen.findByRole("tree");
  fireEvent.click(box("Select lr1/s1 at 2"));
  await pickFile(ATTENTION);
  const top = screen.getAllByRole("treeitem")[0]!;
  top.focus();
  fireEvent.keyDown(top, { key: "Enter" });                                                   // the whole tree closed
  expect(screen.queryByRole("checkbox", { name: "Select lr1/s1 at 2" })).toBeNull();
  fireEvent.click(await within(await screen.findByRole("region", { name: "Analysis launch eval-1" })).findByRole("link", { name: `View results of ${PROBE}` }));
  await screen.findByRole("heading", { name: "Analysis results · eval-1" });
  router.history.back();
  await screen.findByRole("tree");
  expect(screen.getByLabelText("Selected").textContent).toBe("1 checkpoint selected");
  expect((screen.getByRole("combobox", { name: "Analysis session file" }) as HTMLInputElement).value).toBe(ATTENTION);
  expect(screen.queryByRole("checkbox", { name: "Select lr1/s1 at 2" })).toBeNull();       // still collapsed
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  expect(box("Select lr1/s1 at 2").getAttribute("aria-checked")).toBe("true");
});

test("while the launch runs, each run's row shows how far it is; a checkpoint it saves is a ring at once, selected once listed", async () => {
  const stream = liveEventStream();
  let listed = SWEEP;
  const progressOf = (experiment: string, iteration: number, over: Record<string, unknown> = {}) => ({
    experiment, iteration, per_second: 1, max_iterations: 8, checkpoints: [], stopping: null, finished: null, ...over,
  });
  const { sent } = renderAt(`/launches/${SOURCE}`, { active: true, progress: () => stream.response, listing: () => listed });
  await screen.findByRole("tree");
  stream.send(message("events", "1", { reset: false, events: [
    event("launch.run_progress", 1, progressOf("lr1/s1", 5)),
    event("launch.run_progress", 2, progressOf("lr2/s1", 8, { finished: "ok" })),
  ] }));
  expect(await screen.findByRole("img", { name: "lr1/s1: running at iteration 5 of 8" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "lr2/s1: completed (8 iterations)" })).toBeTruthy();

  const reads = () => sent.filter((item) => item.url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`).length;
  const before = reads();
  stream.send(message("events", "2", { reset: false, events: [event("launch.run_progress", 3, progressOf("lr1/s1", 6, { checkpoints: [6] }))] }));
  expect(await screen.findByRole("img", { name: "lr1/s1 at 6" })).toBeTruthy();               // a ring, not selectable yet
  await waitFor(() => expect(reads()).toBe(before + 1));                                       // the listing read again
  listed = { ...SWEEP, experiments: SWEEP.experiments.map((item) => item.experiment === "lr1/s1"
    ? { ...item, checkpoints: [...item.checkpoints, { ...item.checkpoints[0]!, path: "/runs/iteration_6", iteration: 6 }] } : item) };
  stream.send(message("events", "3", { reset: false, events: [event("launch.run_progress", 4, progressOf("lr1/s1", 7, { checkpoints: [6, 7] }))] }));
  await waitFor(() => expect(reads()).toBe(before + 2));
  expect(await screen.findByRole("checkbox", { name: "Select lr1/s1 at 6" })).toBeTruthy();   // listed: selectable
  stream.close();
});

/** The summary of eval-1, which analysed lr1/s1 at 4 and recorded no metric: what the bridge answers when none is
 * asked for; asked for every metric it refuses, there being none. */
const NO_METRICS: Model<"SummaryView"> = { ...SUMMARY, metrics: [], sessions: [{ ...SUMMARY.sessions[0]!, metrics: {} }] };
const REFUSED = { code: "invalid", message: "the sessions found write no scalars", problems: [] };
const PROBED = { analyses: [{ mission: "eval-1", one_session_file: PROBE }] };
/** Whether a checkpoint is drawn as analysed: a dot at its ring's centre. */
const drawnAnalysed = (name: string) => box(name).querySelector(".tree-dot-centre") !== null;

test("a checkpoint analysed by an analysis that records no metric is marked, and its card has its results", async () => {
  renderAt(`/launches/${SOURCE}`, { ...PROBED, active: true,
    summarized: (url) => (url.searchParams.get("metrics") === "false" ? json(NO_METRICS) : json(REFUSED, 422)) });
  await screen.findByRole("tree");
  await waitFor(() => expect(drawnAnalysed("Select lr1/s1 at 4")).toBe(true));
  expect(analysedBy("Select lr1/s1 at 4")).toBe(PROBE);
  expect(drawnAnalysed("Select lr1/s1 at 2")).toBe(false);
  expect(within(ranCard("eval-1")).getByText("Analysed 1 checkpoint of 1 run.")).toBeTruthy();
  expect(within(ranCard("eval-1")).getByRole("link", { name: "View results" })).toBeTruthy();
});

test("when what its analyses analysed cannot be read, the page says so, never that nothing was analysed", async () => {
  renderAt(`/launches/${SOURCE}`, { ...PROBED, summarized: () => json({ code: "invalid", message: "eval-1 is gone", problems: [] }, 422) });
  expect(await screen.findByText(/could not be read: eval-1 is gone/)).toBeTruthy();
  expect(within(ranCard("eval-1")).getByText("What it analysed could not be read.")).toBeTruthy();
  expect(within(newAnalysis()).getByText("What was analysed with it before could not be read.")).toBeTruthy();
  expect(screen.queryByText("No results yet.")).toBeNull();
  expect(screen.queryByText("Not analysed with yet.")).toBeNull();
});

test("an analysis ending while the page is open marks what it analysed", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let ended = false;
    renderAt(`/launches/${SOURCE}`, { ...PROBED,
      pending: () => (ended ? [] : [{ mission: "eval-1" }]),
      // Which checkpoint it analysed is in its record, written as it ends.
      summarized: () => json(ended ? NO_METRICS : { ...NO_METRICS, sessions: [] }) });
    expect(await screen.findByText(/waiting or running: their results show as they end/)).toBeTruthy();
    expect(drawnAnalysed("Select lr1/s1 at 4")).toBe(false);
    // It ends once the summary was last asked for while it ran: the look-up that finds it ended is the last.
    await vi.advanceTimersByTimeAsync(59_000);
    ended = true;
    await vi.advanceTimersByTimeAsync(61_000);
    await waitFor(() => expect(drawnAnalysed("Select lr1/s1 at 4")).toBe(true));
  } finally {
    vi.useRealTimers();
  }
});

test("a resumed launch's runs are queued as their new attempt until it runs, not stopped as their last one ended", async () => {
  const stream = liveEventStream();
  // Its last attempt's events: interrupted at 3, after a checkpoint there.
  const interrupted = (experiment: string) => ({ experiment, iteration: 3, per_second: null, max_iterations: 8, checkpoints: [3],
    stopping: "interrupted", finished: "interrupted", attempt: 1 });
  const rows = ["lr1/s1", "lr2/s1"].map((name) => ({ ...row(name, "pending", "attempt 2"), attempt: 2 }));
  renderAt(`/launches/${SOURCE}`, { active: true, progress: () => stream.response, rows });
  await screen.findByRole("tree");
  stream.send(message("events", "1", { reset: false, events: [
    event("launch.run_progress", 1, interrupted("lr1/s1")),
    event("launch.run_progress", 2, interrupted("lr2/s1")),
  ] }));
  expect(await screen.findByRole("img", { name: "lr2/s1 at 3" })).toBeTruthy();       // its events read
  expect(screen.getByRole("img", { name: "lr1/s1: queued (attempt 2)" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "lr2/s1: queued (attempt 2)" })).toBeTruthy();

  // Its new attempt starts: it runs again.
  stream.send(message("events", "2", { reset: false, events: [event("launch.run_progress", 3,
    { ...interrupted("lr1/s1"), iteration: 4, stopping: null, finished: null, attempt: 2 })] }));
  expect(await screen.findByRole("img", { name: "lr1/s1: running at iteration 4 of 8 (attempt 2)" })).toBeTruthy();
  stream.close();
});
