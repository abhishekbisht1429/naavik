import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { event, fakeBridge, json, liveEventStream, message } from "../../api/testing";
import { routeTree } from "../../app/router";

afterEach(cleanup);

const SOURCE = "train-20261129T090000Z-0123456789ab";
const OTHER = "train-20261130T090000Z-ba9876543210";
const EVAL = "eval-20261201T090000Z-00112233aabb";
const FILE = "campaigns/vit/sessions/analysis/probe.yaml";
const NONE = { items: [], next_cursor: null, unreachable_hosts: [], warnings: [] };

type Kind = Model<"MissionStatus">["kind"];
type Analysed = Model<"MissionStatus">["analysed"];

function row(name: string, state: string, more: Partial<Model<"ExperimentState">> = {}): Model<"ExperimentState"> {
  return { name, values: "", variant: [], settings: [], state, detail: "", attempt: 1, live: false, in_queue: false, waiting: null,
    config_file: null, blocked_by: null, log: null, waiting_for: null, location: null, ...more };
}

const at = (experiment: string, iteration: number | null, mission = SOURCE) => ({ mission, experiment, iteration });

/** Two training runs at two checkpoints each, and an experiment whose checkpoint the launch does not name. */
const ANALYSED: Analysed = {
  "eval/000": at("lr1/s1", 2), "eval/001": at("lr1/s1", 4), "eval/002": at("lr2/s1", 2), "eval/003": at("lr2/s1", 4),
};
const ROWS = [
  row("eval/000", "done"), row("eval/001", "running"), row("eval/002", "done"),
  row("eval/003", "failed (exit 1)", { detail: "RuntimeError: boom" }), row("eval/extra", "pending"),
];

interface Options {
  kind?: Kind | undefined;
  analysed?: Analysed;
  rows?: Model<"ExperimentState">[];
  steps?: Model<"ExperimentState">[];
  sources?: string[];
  /** What its analyses measured (`/presentation/analysis/quantities`); none: the launch recorded nothing. */
  measured?: Model<"AnalysisQuantitiesView">;
  /** The checkpoints of the launch it analysed, as listed (none: they cannot be listed). */
  listing?: Model<"MissionCheckpointsView">;
  /** The other launches that analysed the same launch (by name), with the session file each ran. */
  others?: Record<string, string>;
  /** What its runs said of their progress (`launch.run_progress`'s data, one per run); none: its stream is not there. */
  progress?: Record<string, unknown>[];
}

function status(options: Options) {
  const { analysed = ANALYSED, rows = ROWS, steps = [], sources = [SOURCE] } = options;
  // A kind given as undefined is a status that says none (one from before launches had kinds).
  const kind = "kind" in options ? options.kind : "analysis";
  return {
    warnings: [],
    mission: { mission: EVAL, created: null, host: null, launched_with_host: "cluster", batch_dir: null, description: "",
               experiment_count: rows.length, status: "submitted", state: "completed", active: false, error: null, origin: "local",
               submitted_from: null, now: null, problem: null, attempts: [], campaign: "vit", launched_file: null,
               mission_file_version: null, number: null, version_number: null, source_missions: sources, one_session_file: FILE },
    host: { transport: "ssh", name: "cluster" },
    problem: null, experiments: rows, steps, kind, analysed,
  };
}

function renderAt(path: string, options: Options = {}) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" });
    if (url.pathname === `/api/v1/missions/${EVAL}`) return json(status(options));
    if (url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true") return json(NONE);
    if (url.pathname === "/api/v1/missions") {
      const others = Object.entries(options.others ?? {}).map(([mission, file]) => ({ mission, created: null, one_session_file: file, kind: "analysis" }));
      return json({ ...NONE, items: [{ mission: EVAL, created: null, one_session_file: FILE, kind: "analysis" }, ...others] });
    }
    if (url.pathname === `/api/v1/missions/${EVAL}/progress/events` && options.progress) {
      const stream = liveEventStream();
      stream.send(message("events", "1", { reset: false, events: options.progress.map((data, index) => event("launch.run_progress", index + 1, data)) }));
      return stream.response;
    }
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints` && options.listing) return json(options.listing);
    if (url.pathname === "/api/v1/presentation/analysis/quantities" && options.measured) return json(options.measured);
    if (url.pathname === "/api/v1/presentation/analysis/quantities") {
      return json({ analysis: FILE, launches: [], notes: [], quantities: [], runs: [], settings: [] });
    }
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, asked: bridge.asked };
}

const title = (name: string) => screen.findByRole("heading", { name });
const fold = () => screen.getByRole("button", { name: "Run details" });
const details = () => screen.queryByRole("region", { name: "Run details" });
const phase = (name: string) => screen.queryByRole("region", { name });
const href = (link: HTMLElement) => decodeURIComponent(link.getAttribute("href") ?? "");

test("an analysis launch's page is titled as one and says what it analysed, with which session file, where", async () => {
  renderAt(`/launches/${EVAL}`);
  await title(`Analysis launch: ${EVAL}`);
  const line = screen.getByLabelText("What it analysed, with what, where");
  expect(href(within(line).getByRole("link", { name: `Analysed launch ${SOURCE}` }))).toBe(`/launches/${SOURCE}`);
  expect(line.textContent).toContain("2 runs × 2 checkpoints");
  expect(href(within(line).getByRole("link", { name: FILE }))).toBe(`/sessions/${FILE}`);
  expect(line.textContent).toContain("on cluster");
  // Its results are on this page: nothing in its header leads to another page of them.
  expect(screen.queryByRole("link", { name: "Results" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Open results" })).toBeNull();
});

const standing = () => screen.findByLabelText("Where its analyses stand");

test("where its analyses stand is said from the start: how many in each state, a failed one with its log, each one with its page", async () => {
  renderAt(`/launches/${EVAL}`);
  const line = within(await standing());
  expect(line.getByText("4 analyses · 2 done · 1 running · 1 failed (exit 1)")).toBeTruthy();
  // One that failed is named with what it analysed, and leads to its log.
  const failed = within(line.getByRole("list", { name: "Analyses that failed" }));
  expect(failed.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["failed (exit 1):lr2/s1 @ 4→ its log"]);
  expect(href(failed.getByRole("link", { name: "The log of eval/003" }))).toBe(`/launches/${EVAL}/experiments/eval/003`);
  // Each analysis: its state, what it analysed, its page.
  const each = within(line.getByRole("list", { name: "Each analysis", hidden: true }));
  expect(each.getAllByRole("listitem", { hidden: true }).map((item) => item.textContent))
    .toEqual(["donelr1/s1 @ 2eval/000", "runninglr1/s1 @ 4eval/001", "donelr2/s1 @ 2eval/002", "failed (exit 1)lr2/s1 @ 4eval/003"]);
  expect(href(each.getByRole("link", { name: "eval/001: running", hidden: true }))).toBe(`/launches/${EVAL}/experiments/eval/001`);
  // The table it had of them is gone: the runs it read are the tree's.
  expect(screen.queryByRole("table", { name: /^What it analysed/ })).toBeNull();
  expect(screen.queryByRole("heading", { name: "What it analysed" })).toBeNull();
});

const checkpoint = (iteration: number) => ({ path: `/runs/iteration_${iteration}`, iteration, total_iterations: 4, created_at: null });
const listed = (experiment: string, lr: number, iterations: number[]) => ({
  experiment, variant: [{ address: { path: ["lr"] }, value: lr }], settings: [{ label: "lr", value: lr }], checkpoints: iterations.map(checkpoint),
});
const LISTING = {
  warnings: [], mission: SOURCE, where: "on cluster (read-only)",
  experiments: [listed("lr1/s1", 1, [2, 4]), listed("lr2/s1", 2, [2, 4])],
} as unknown as Model<"MissionCheckpointsView">;
const dot = (name: string) => screen.getByRole("img", { name });

test("the runs it reads are drawn before anything is recorded, each checkpoint it analyses marked with where its analysis stands", async () => {
  renderAt(`/launches/${EVAL}`, { listing: LISTING, rows: [row("eval/000", "queued"), ROWS[1]!, ROWS[2]!, ROWS[3]!] });
  const results = within((await title("Results")).closest("section")!);
  await results.findByRole("tree");
  await waitFor(() => expect(dot("lr1/s1 at 2, its analysis queued")).toBeTruthy());
  expect(dot("lr1/s1 at 4, its analysis running").querySelector("[data-mark]")?.getAttribute("data-mark")).toBe("running");
  expect(dot("lr2/s1 at 4, its analysis failed").querySelector("title")?.textContent).toContain("eval/003: failed (exit 1) (RuntimeError: boom)");
  // One that ended well, with nothing read of it yet, has no mark.
  expect(dot("lr2/s1 at 2").querySelector("[data-mark]")).toBeNull();
  // What the marks are, and nothing to select yet.
  expect(within(results.getByRole("list", { name: "What the dots are" })).getAllByRole("listitem").map((item) => item.textContent))
    .toEqual(["queued", "running", "failed", "done"]);
  expect(results.queryByRole("checkbox")).toBeNull();
  expect(await results.findByText("This launch has recorded nothing yet.")).toBeTruthy();
  expect(results.getByText("4 analyses · 1 queued · 1 running · 1 done · 1 failed (exit 1)")).toBeTruthy();
});

test("an experiment that names no checkpoint is listed under the results, so none is missing from the page", async () => {
  renderAt(`/launches/${EVAL}`);
  const others = within(await screen.findByRole("list", { name: "Experiments whose checkpoint is not known" }));
  expect(others.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["eval/extrapending"]);
  expect(href(others.getByRole("link", { name: "eval/extra" }))).toBe(`/launches/${EVAL}/experiments/eval/extra`);
});

test("a checkpoint chosen when the analysis starts is said so where its analysis is listed", async () => {
  renderAt(`/launches/${EVAL}`, { analysed: { "eval/000": at("lr1/s1", 4), "eval/001": at("lr1/s1", null) }, rows: ROWS.slice(0, 2) });
  const each = within(within(await standing()).getByRole("list", { name: "Each analysis", hidden: true }));
  expect(each.getAllByRole("listitem", { hidden: true }).map((item) => item.textContent))
    .toEqual(["donelr1/s1 @ 4eval/000", "runninglr1/s1 @ the checkpoint chosen when it startseval/001"]);
});

test("an analysis of several launches has its results of each, under the launch's name", async () => {
  renderAt(`/launches/${EVAL}`, {
    sources: [SOURCE, OTHER], rows: ROWS.slice(0, 2),
    analysed: { "eval/000": at("lr1/s1", 4), "eval/001": at("lr9/s1", 8, OTHER) },
  });
  const results = within((await title("Results")).closest("section")!);
  expect(results.getByRole("heading", { name: SOURCE })).toBeTruthy();
  expect(results.getByRole("heading", { name: OTHER })).toBeTruthy();
  await waitFor(() => expect(results.getAllByLabelText("Where its analyses stand").map((line) => line.firstChild?.textContent))
    .toEqual(["1 analysis · 1 done", "1 analysis · 1 running"]));
});

test("other launches that analysed it with the same session file are said, with the way to see them together", async () => {
  renderAt(`/launches/${EVAL}`, { others: { "eval-older": FILE, "eval-other-file": "configs/else.yaml" } });
  const said = await screen.findByLabelText(`Other analyses of ${SOURCE} with this file`);
  expect(said.textContent).toContain("1 other launch analysed it with this session file");
  const together = new URL(within(said).getByRole("link", { name: "view their results together" }).getAttribute("href")!, "http://x");
  expect(decodeURIComponent(together.pathname)).toBe(`/launches/${SOURCE}/analysis/results`);
  expect(together.search).toContain(encodeURIComponent(FILE));
  expect(together.search).not.toContain("launches");
});

test("the results address of one analysis launch leads to that launch's own page", async () => {
  const { router } = renderAt(`/launches/${SOURCE}/analysis/results?file=${encodeURIComponent(FILE)}&launches=${encodeURIComponent(JSON.stringify([EVAL]))}`);
  await waitFor(() => expect(router.state.location.pathname).toBe(`/launches/${EVAL}`));
  expect(await title(`Analysis launch: ${EVAL}`)).toBeTruthy();
});

test("how the launch went is under Run details, closed at first: its phases, runs and other actions are inside it, not outside", async () => {
  renderAt(`/launches/${EVAL}`);
  await title(`Analysis launch: ${EVAL}`);
  expect(fold().getAttribute("aria-expanded")).toBe("false");
  expect(details()).toBeNull();
  expect(["Launch", "Setup", "Experiment Run"].map(phase)).toEqual([null, null, null]);
  expect(screen.queryByRole("tree")).toBeNull();
  // What matters to an analysis stays in its header.
  for (const name of ["Cancel all", "Fetch", "Edit launch annotations"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Resume or restart" })).toBeNull();

  fireEvent.click(fold());
  const inside = within(details()!);
  for (const name of ["Launch", "Setup", "Experiment Run"]) expect(inside.getByRole("region", { name })).toBeTruthy();
  expect(inside.getByRole("button", { name: "Resume or restart" })).toBeTruthy();
  expect(inside.getByRole("button", { name: "Usage" })).toBeTruthy();
  expect(inside.getByRole("button", { name: "Action history" })).toBeTruthy();
  // Its runs as its status has them: nothing of a training launch's checkpoints to select or analyse.
  expect(await inside.findByRole("link", { name: "Open experiment eval/003" })).toBeTruthy();
  expect(inside.queryByRole("region", { name: "New analysis" })).toBeNull();
  expect(inside.queryByRole("button", { name: "Select by rule" })).toBeNull();
  expect(inside.queryByRole("checkbox")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Cancel all" })).toHaveLength(1);                // each action once
});

test("its runs are drawn by the stages they go through, not by iteration: the milestones named, each run's place and what it runs", async () => {
  const plan = { iterations: 157, epochs: 1, setup: ["trained_model"], pre_iteration: [], steps: ["forward", "segmentation_scores"], post_iteration: ["data_recorder"], teardown: [] };
  const progressOf = (experiment: string, over: Record<string, unknown>) => ({
    experiment, iteration: null, per_second: 2, max_iterations: 157, checkpoints: [], stopping: null, finished: null, plan, ...over,
  });
  renderAt(`/launches/${EVAL}`, { progress: [
    progressOf("eval/000", { iteration: 157, finished: "ok" }),
    progressOf("eval/001", { iteration: 57, phase: "step", component: "segmentation_scores" }),
    progressOf("eval/003", { iteration: 0, phase: "setup", component: "trained_model", finished: "failed" }),
  ] });
  await title(`Analysis launch: ${EVAL}`);
  fireEvent.click(fold());
  const inside = within(details()!);
  expect(await inside.findByRole("img", { name: "eval/001: batch 57 of 157 · segmentation_scores" })).toBeTruthy();
  expect(inside.getByRole("img", { name: "eval/003: failed in setup: trained_model" })).toBeTruthy();
  expect(inside.getByRole("img", { name: "eval/000: done" })).toBeTruthy();
  expect(inside.getByRole("img", { name: "eval/extra: queued" })).toBeTruthy();
  // The scale is a run's strip: its milestones, nothing of training to place by or to zoom into.
  // (each named from its mark, cut to its part; whole, with what it is made of, on hover)
  const scale = inside.getByRole("group", { name: "The stages of a run" });
  expect([...scale.querySelectorAll(".tree-stage-name title")].map((each) => each.textContent)).toEqual([
    "setup: trained_model", "pass over the data: forward › segmentation_scores › data_recorder", "wrap-up",
  ]);
  expect(inside.queryByRole("radiogroup", { name: "Place the checkpoints by" })).toBeNull();
  expect(inside.queryByLabelText("Part of training shown")).toBeNull();
  expect(inside.getByText("batch 57 of 157 · segmentation_scores")).toBeTruthy();              // said on its row too
});

test("an analysis launch's results are below its experiment runs", async () => {
  renderAt(`/launches/${EVAL}`);
  await title(`Analysis launch: ${EVAL}`);
  const results = screen.getByRole("region", { name: "Results" });
  expect(fold().compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(fold());
  const runs = screen.getByRole("region", { name: "Experiment Run" });
  expect(runs.compareDocumentPosition(screen.getByRole("region", { name: "Results" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("Run details open by themselves for a setup step that failed, and for a setup step the address asks for", async () => {
  renderAt(`/launches/${EVAL}`, { steps: [row("setup", "failed (exit 1)", { log: "logs/setup/1.out" })] });
  await title(`Analysis launch: ${EVAL}`);
  expect(fold().getAttribute("aria-expanded")).toBe("true");
  expect(fold().textContent).toContain("a setup step failed");
  expect(within(details()!).getByRole("region", { name: "Setup" })).toBeTruthy();
  // Closed by hand, they stay closed.
  fireEvent.click(fold());
  expect(details()).toBeNull();
  cleanup();

  renderAt(`/launches/${EVAL}?setup=setup`, { steps: [row("setup", "built", { log: "logs/setup/1.out" })] });
  await title(`Analysis launch: ${EVAL}`);
  const setup = within(details()!).getByRole("region", { name: "Setup" });
  expect(within(setup).getByRole("button", { name: "Hide log for setup", expanded: true })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(setup));                              // gone to, as on any launch's page
});

test("Run details opened are remembered open on an analysis launch's page shown later", async () => {
  renderAt(`/launches/${EVAL}`);
  await title(`Analysis launch: ${EVAL}`);
  fireEvent.click(fold());
  cleanup();

  renderAt(`/launches/${EVAL}`);
  await title(`Analysis launch: ${EVAL}`);
  expect(fold().getAttribute("aria-expanded")).toBe("true");
  expect(within(details()!).getByRole("region", { name: "Launch" })).toBeTruthy();
});

test.each<[string, Kind | undefined]>([["training", "training"], ["mixed", "mixed"], ["of no known kind", null], ["from before kinds", undefined]])(
  "a launch that is %s has its page as before: its phases in sight, no fold, no table", async (_, kind) => {
    renderAt(`/launches/${EVAL}`, { kind });
    await title(`Launch: ${EVAL}`);
    for (const name of ["Launch", "Setup", "Experiment Run"]) expect(phase(name)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run details" })).toBeNull();
    expect(screen.queryByLabelText("Where its analyses stand")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Results" })).toBeNull();
    expect(screen.getByText("More actions")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Runs and checkpoints" })).toBeTruthy();
  });

test("its results say so in a line while it has recorded nothing", async () => {
  renderAt(`/launches/${EVAL}`);
  const recorded = within((await title("Results")).closest("section")!);
  expect(await recorded.findByText("This launch has recorded nothing yet.")).toBeTruthy();
  expect(recorded.queryByRole("link", { name: "Open results" })).toBeNull();
});

const MEASURED: Model<"AnalysisQuantitiesView"> = {
  analysis: FILE, launches: [EVAL], notes: [],
  quantities: [{ name: "acc", kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean", "sum", "min", "max", "last"], weight: null, weighs: [], analyses: 3, axes: [],
    combine: "mean", combine_source: "config", combines: ["mean", "sum", "min", "max", "last", "concat"], sample_axis: null, batches: 3, session_file: FILE }],
  runs: [{ launch: SOURCE, experiment: "lr1/s1", settings: { lr: 1 }, checkpoints: [2, 4], analysed_with: [{ settings: {}, checkpoints: [2, 4] }], total_iterations: null },
    { launch: SOURCE, experiment: "lr2/s1", settings: { lr: 2 }, checkpoints: [4], analysed_with: [{ settings: {}, checkpoints: [4] }], total_iterations: null }],
  settings: [{ name: "lr", of: "training", values: [1, 2], seed: false }],
};

test("its results are drawn in place: this launch's alone, every checkpoint it analysed selected", async () => {
  const { asked } = renderAt(`/launches/${EVAL}`, { measured: MEASURED });
  const recorded = within((await title("Results")).closest("section")!);
  await waitFor(() => expect(recorded.getByLabelText("How many selected").textContent).toBe("3 of 3 analysed checkpoints selected"));
  expect(recorded.queryByText(/^Select analysed checkpoints on the tree/)).toBeNull();
  expect(recorded.queryByText("This launch has recorded nothing yet.")).toBeNull();
  // Asked of the training launch it analysed, for this launch and its session file.
  const own = asked.filter((url) => url.pathname === "/api/v1/presentation/analysis/quantities").map((url) => url.searchParams);
  expect(own.every((search) => search.get("analysis") === FILE)).toBe(true);
  expect(own.some((search) => search.getAll("mission").join() === EVAL)).toBe(true);
});
