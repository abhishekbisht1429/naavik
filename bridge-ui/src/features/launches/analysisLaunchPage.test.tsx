import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json } from "../../api/testing";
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
    if (url.pathname === "/api/v1/missions") return json({ ...NONE, items: [{ mission: EVAL, created: null, one_session_file: FILE }] });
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
  // Its results, from the header: the page of this launch's analyses of the launch analysed, with its session file.
  const results = new URL(screen.getByRole("link", { name: "Results" }).getAttribute("href")!, "http://x");
  expect(decodeURIComponent(results.pathname)).toBe(`/launches/${SOURCE}/analysis/results`);
  expect(results.search).toContain(encodeURIComponent(EVAL));
  expect(results.search).toContain(encodeURIComponent(FILE));
});

test("what it analysed is a table: a training run a row, a checkpoint a column, each cell its experiment's state and page", async () => {
  renderAt(`/launches/${EVAL}`);
  const table = within(await screen.findByRole("table", { name: `What it analysed of ${SOURCE}` }));
  expect(table.getAllByRole("columnheader").map((each) => each.textContent)).toEqual(["training run", "2", "4"]);
  expect(table.getAllByRole("rowheader").map((each) => each.textContent)).toEqual(["lr1/s1", "lr2/s1"]);
  expect(href(table.getByRole("link", { name: "Training run lr2/s1" }))).toBe(`/launches/${SOURCE}/experiments/lr2/s1`);

  // Each cell: the experiment of this launch there, saying its state and opening its page.
  const cellsOf = (run: string) => within(table.getByRole("rowheader", { name: `Training run ${run}` }).closest("tr")!).getAllByRole("cell");
  expect(cellsOf("lr1/s1").map((cell) => cell.textContent)).toEqual(["done", "running"]);
  expect(href(within(cellsOf("lr1/s1")[1]!).getByRole("link", { name: "eval/001: running" }))).toBe(`/launches/${EVAL}/experiments/eval/001`);

  // One that failed is marked, and leads to its log.
  const [done, failed] = cellsOf("lr2/s1");
  expect(within(failed!).getByRole("link", { name: "eval/003: failed (exit 1)" })).toBeTruthy();
  expect(href(within(failed!).getByRole("link", { name: "The log of eval/003" }))).toBe(`/launches/${EVAL}/experiments/eval/003`);
  expect([done!.hasAttribute("data-failed"), failed!.hasAttribute("data-failed")]).toEqual([false, true]);
});

test("an experiment that names no checkpoint is listed under the table, so none is missing from the page", async () => {
  renderAt(`/launches/${EVAL}`);
  const others = within(await screen.findByRole("list", { name: "Experiments whose checkpoint is not known" }));
  expect(others.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["eval/extrapending"]);
  expect(href(others.getByRole("link", { name: "eval/extra" }))).toBe(`/launches/${EVAL}/experiments/eval/extra`);
});

test("a checkpoint chosen when the analysis starts has a column of its own, after the iterations", async () => {
  renderAt(`/launches/${EVAL}`, { analysed: { "eval/000": at("lr1/s1", 4), "eval/001": at("lr1/s1", null) }, rows: ROWS.slice(0, 2) });
  const table = within(await screen.findByRole("table", { name: `What it analysed of ${SOURCE}` }));
  expect(table.getAllByRole("columnheader").map((each) => each.textContent)).toEqual(["training run", "4", "when it starts"]);
  expect(table.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["done", "running"]);
});

test("an analysis of several launches has a table for each", async () => {
  renderAt(`/launches/${EVAL}`, {
    sources: [SOURCE, OTHER], rows: ROWS.slice(0, 2),
    analysed: { "eval/000": at("lr1/s1", 4), "eval/001": at("lr9/s1", 8, OTHER) },
  });
  expect(within(await screen.findByRole("table", { name: `What it analysed of ${SOURCE}` })).getAllByRole("rowheader").map((each) => each.textContent))
    .toEqual(["lr1/s1"]);
  expect(within(screen.getByRole("table", { name: `What it analysed of ${OTHER}` })).getAllByRole("columnheader").map((each) => each.textContent))
    .toEqual(["training run", "8"]);
  expect(screen.getAllByRole("link", { name: /^Results of / }).map((link) => link.textContent)).toEqual([`Results of ${SOURCE}`, `Results of ${OTHER}`]);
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
    expect(screen.queryByRole("table", { name: /^What it analysed/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "What it recorded" })).toBeNull();
    expect(screen.getByText("More actions")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Runs and checkpoints" })).toBeTruthy();
  });

test("what it recorded says so in a line while it has recorded nothing, and leads to its results page", async () => {
  renderAt(`/launches/${EVAL}`);
  const recorded = within((await title("What it recorded")).closest("section")!);
  expect(await recorded.findByText("This launch has recorded nothing yet.")).toBeTruthy();
  const open = new URL(recorded.getByRole("link", { name: "Open results" }).getAttribute("href")!, "http://x");
  expect(decodeURIComponent(open.pathname)).toBe(`/launches/${SOURCE}/analysis/results`);
  expect(open.href).toBe(new URL(screen.getByRole("link", { name: "Results" }).getAttribute("href")!, "http://x").href);
});

const MEASURED: Model<"AnalysisQuantitiesView"> = {
  analysis: FILE, launches: [EVAL], notes: [],
  quantities: [{ name: "acc", kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean", "min", "max"], weight: null, weighs: [], analyses: 3, axes: [] }],
  runs: [{ launch: SOURCE, experiment: "lr1/s1", settings: { lr: 1 }, checkpoints: [2, 4], analysed_with: [{ settings: {}, checkpoints: [2, 4] }], total_iterations: null },
    { launch: SOURCE, experiment: "lr2/s1", settings: { lr: 2 }, checkpoints: [4], analysed_with: [{ settings: {}, checkpoints: [4] }], total_iterations: null }],
  settings: [{ name: "lr", of: "training", values: [1, 2], seed: false }],
};

test("what it recorded is its results in place: this launch's alone, every checkpoint it analysed selected", async () => {
  const { asked } = renderAt(`/launches/${EVAL}`, { measured: MEASURED });
  const recorded = within((await title("What it recorded")).closest("section")!);
  await waitFor(() => expect(recorded.getByLabelText("How many selected").textContent).toBe("3 of 3 analysed checkpoints selected"));
  expect(recorded.queryByText(/^Select analysed checkpoints on the tree/)).toBeNull();
  expect(recorded.queryByText("This launch has recorded nothing yet.")).toBeNull();
  // Asked of the training launch it analysed, for this launch and its session file.
  const own = asked.filter((url) => url.pathname === "/api/v1/presentation/analysis/quantities").map((url) => url.searchParams);
  expect(own.every((search) => search.get("analysis") === FILE)).toBe(true);
  expect(own.some((search) => search.getAll("mission").join() === EVAL)).toBe(true);
});
