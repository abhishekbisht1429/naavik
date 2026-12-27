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

const NAME = "analysis/probe/000";
const TRAINING = "train-20261129T090000Z-0123456789ab";
const BASE = `/api/v1/missions/m/experiments/${NAME}`;

function state(name: string, more: Partial<Model<"ExperimentState">> = {}): Model<"ExperimentState"> {
  return {
    name, values: "", variant: null, settings: [], state: "done", detail: "", attempt: 1, live: false, in_queue: false,
    waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: null, ...more,
  };
}

const SETUP: Model<"ExperimentStep"> = { step: state("setup", { state: "built" }), record: { status: "built" }, log: "logs/setup/1.out" };

const ANALYSIS: Model<"ExperimentDetail"> = {
  warnings: [],
  host: { transport: "ssh", name: "cluster" } as Model<"Host">,
  experiment: state(NAME),
  record: { exit_status: 0 },
  config: { probe: "linear" },
  config_text: "probe: linear\n",
  attempts: [{ attempt: 1, job_ref: "7", log: "logs/1.out" }],
  checkpoints: [],
  steps: [SETUP],
  kind: "analysis",
  analysed: { mission: TRAINING, experiment: "coco/000", iteration: 41502 },
};

/** What its session recorded: two numbers at its one iteration, and a tensor. */
const RECORDED = [
  event("session.metrics", 1, { iteration: 41502, values: { iou: 0.712, boundary_f: 0.644 } }),
  event("session.data_saved", 2, { name: "masks", iteration: 41502, path: "data/masks.npz", kind: "tensor", shape: [2, 2] }),
];

function show(detail: Model<"ExperimentDetail">, events: ReturnType<typeof event>[] | null = RECORDED,
  more?: (url: URL, sent: { method: string; body: unknown }) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => {
    const answered = more?.(url, sent);
    if (answered) return answered;
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "1", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === BASE) return json(detail);
    if (url.pathname === `${BASE}/events` && events) {
      const stream = liveEventStream();
      stream.send(message("events", "1", { reset: false, events }));
      return stream.response;
    }
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/launches/m/experiments/${NAME}`] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { outputs: () => bridge.asked.filter((url) => url.pathname.endsWith("/output")) };
}

/** The tabs of a training experiment's page, by their names. */
const TABS = [/^Metrics/, /^Data/, "Files", "Logs", /^Checkpoints and attempts/, "Record"];
const fold = () => screen.getByRole("button", { name: "Run details" });
const details = () => screen.queryByRole("region", { name: "Run details" });
const section = (name: string) => within(screen.getByRole("heading", { name }).closest("section")!);

test("an analysis's page is titled by the run and checkpoint it analysed, and links to the launch analysed and its own", async () => {
  show(ANALYSIS);
  expect(await screen.findByRole("heading", { name: "Analysis: coco/000 at iteration 41502" })).toBeTruthy();
  expect(screen.getByLabelText("Its own name").textContent).toBe(NAME);
  expect(screen.getByRole("link", { name: `Analysed launch ${TRAINING}` }).getAttribute("href")).toBe(`/launches/${TRAINING}`);
  expect(screen.getByRole("link", { name: "Its launch m" }).getAttribute("href")).toBe("/launches/m");
  expect(screen.getByText("cluster", { exact: true }).parentElement!.textContent).toContain("attempt 1");   // how it stands, as on any experiment
  expect(screen.getByText("done")).toBeTruthy();
});

test("what it recorded is in sight without choosing a tab: its numbers, its data, then its log", async () => {
  const { outputs } = show(ANALYSIS);
  await screen.findByRole("heading", { name: "Recorded" });
  expect(TABS.map((name) => screen.queryByRole("tab", { name }))).toEqual(TABS.map(() => null));
  // Its numbers: the values it recorded, without the columns of a training run's figures it has none of.
  const numbers = await within(section("Recorded").getByRole("table", { name: "Metrics" })).findByText("0.712");
  const table = within(numbers.closest("table")!);
  expect(table.getAllByRole("columnheader").map((each) => each.textContent)).toEqual(["Iteration", "iou", "boundary_f"]);
  expect(table.getAllByRole("cell").map((each) => each.textContent)).toEqual(["41502", "0.712", "0.644"]);
  expect(section("Recorded").getByRole("radio", { name: "Charts" })).toBeTruthy();              // or as charts
  expect((await section("Recorded").findByLabelText("Recorded value") as HTMLInputElement).value).toBe("masks");
  // Its log is read at once.
  expect(screen.getByRole("heading", { name: "Log" })).toBeTruthy();
  await waitFor(() => expect(outputs().map((url) => url.pathname)).toEqual([`${BASE}/output`]));
});

/** A quantity the analysis recorded at 157 batches, with no combine unless `more` says one. */
function quantity(name: string, more: Partial<Model<"AnalysisQuantityView">> = {}): Model<"AnalysisQuantityView"> {
  return {
    name, kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean", "sum", "min", "max", "last"], weight: null, weighs: [],
    analyses: 1, axes: [], combine: null, combine_source: null, combines: ["mean", "sum", "min", "max", "last", "concat"], sample_axis: null,
    batches: 157, session_file: "configs/probe.yaml", ...more,
  };
}

test("what it recorded is combined over its batches where a strategy says how: a row per quantity, its control, its result", async () => {
  const chosen: unknown[] = [];
  show(ANALYSIS, RECORDED, (url, sent) => {
    if (!url.pathname.startsWith("/api/v1/presentation/analysis/")) return undefined;
    const route = url.pathname.slice("/api/v1/presentation/analysis/".length);
    if (route === "combine") { chosen.push(sent.body); return json({ items: [] }); }
    // Everything read of it is of this one analysis: its launch, narrowed to its experiment.
    if ([url.searchParams.getAll("mission"), url.searchParams.getAll("include")].join() !== ["m", NAME].join()) return undefined;
    if (route === "quantities") {
      return json({ analysis: null, launches: ["m"], notes: [], runs: [], settings: [], quantities: [
        quantity("iou"), quantity("acc", { combine: "mean", combine_source: "config", weight: "n" }), quantity("n"),
        quantity("confusion", { kind: "tensor", combine: "sum", combine_source: "override", axes: [{ name: "truth", labels: ["a", "b"] }, { name: "said", labels: ["a", "b"] }] }),
      ] });
    }
    if (route === "values") {
      return json({ quantity: "acc", field: "mean", role: "sample", repeats: "newest", axis: null, along: "iteration", notes: [],
        cells: [{ value: 0.712, samples: 157, low: 0.21, high: 0.97, nonfinite: 0, missing_weight: 0, entry: null }] });
    }
    if (route === "combined") {
      return json({ quantity: "confusion", kind: "tensor", iteration: 157, iterations: [157], shape: [2, 2], dtype: "float64", columns: null,
        view: "table", views: ["heatmap", "table"], at: [], lines: [], cells: null, histogram: null, image: null,
        table: { columns: ["0", "1"], rows: [[5, 1], [2, 5]], total_rows: 2 }, scatter: null, picture: null, notes: [], combine: "sum", batches: 157 });
    }
    return undefined;
  });
  const combined = within(await screen.findByRole("group", { name: "Combined over batches" }));
  const row = (name: string) => within(combined.getByRole("group", { name: `${name} over batches` }));
  const strategy = (name: string) => (row(name).getByRole("combobox", { name: `${name}: combine over batches` }) as HTMLInputElement).value;
  expect(["iou", "acc", "n", "confusion"].map(strategy)).toEqual(["none", "mean", "none", "sum"]);
  expect(row("iou").getByText("157 values")).toBeTruthy();
  expect(row("iou").queryByLabelText(/^iou: (mean|sum|min|max|last|concat)$/)).toBeNull();   // no strategy: no result, and nothing says it is owed one
  // A number: its value, and what it is of; from the session file, with what weighs it.
  expect((await row("acc").findByLabelText("acc: mean")).textContent).toContain("0.712");
  expect(row("acc").getByLabelText("acc: mean").textContent).toContain("n 157 · min 0.21 · max 0.97");
  expect([(row("acc").getByRole("combobox", { name: "acc: weight" }) as HTMLInputElement).value, row("acc").getByText("config").textContent]).toEqual(["n", "config"]);
  // An array: drawn as any recorded value; chosen here, and undone here.
  expect(row("confusion").getByText("157 arrays")).toBeTruthy();
  expect((await row("confusion").findByLabelText("confusion: sum")).textContent).toContain("[2, 2] · 157 batches");
  expect(row("confusion").getByText("override")).toBeTruthy();
  fireEvent.click(row("confusion").getByRole("button", { name: "confusion: remove override" }));
  await waitFor(() => expect(chosen).toEqual([{ session_file: "configs/probe.yaml", quantity: "confusion", combine: "none", weight: null, sample_axis: null, present: false }]));
  // Its values batch by batch stay below.
  expect(section("Recorded").getByRole("heading", { name: "Per batch" })).toBeTruthy();
  expect(section("Recorded").getByRole("table", { name: "Metrics" })).toBeTruthy();
});

test("how its run went is under Run details, closed at first and remembered open: attempts, files, record, config", async () => {
  show(ANALYSIS);
  await screen.findByRole("heading", { name: "Recorded" });
  expect(fold().getAttribute("aria-expanded")).toBe("false");
  expect(details()).toBeNull();
  expect(screen.queryByRole("table", { name: "Attempts" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Record of Run" })).toBeNull();
  expect(screen.queryByRole("button", { name: "View config" })).toBeNull();
  expect(screen.queryByText(/^loss \(iteration/)).toBeNull();

  fireEvent.click(fold());
  const inside = within(details()!);
  expect(inside.queryByText(/^loss \(iteration/)).toBeNull();                                   // no training figures: it runs one pass
  expect(inside.getByRole("table", { name: "Attempts" })).toBeTruthy();
  expect(inside.getByText("no checkpoints yet")).toBeTruthy();
  expect(inside.getByRole("heading", { name: "Files" })).toBeTruthy();
  expect(within(inside.getByRole("region", { name: "Record of Run" })).getByText(/exit_status/)).toBeTruthy();
  fireEvent.click(inside.getByRole("button", { name: "View config" }));
  expect(await screen.findByRole("dialog", { name: "Config, fixed at launch" })).toBeTruthy();
  cleanup();

  show(ANALYSIS);
  await screen.findByRole("heading", { name: "Recorded" });
  expect(fold().getAttribute("aria-expanded")).toBe("true");
});

test("Run details open by themselves when it failed before recording anything, or a setup prerequisite failed", async () => {
  show({ ...ANALYSIS, experiment: state(NAME, { state: "failed (exit 1)", detail: "ImportError" }), record: { exit_status: 1 } }, null);
  await screen.findByText("Ended before the session started");                                  // said in sight
  await waitFor(() => expect(fold().getAttribute("aria-expanded")).toBe("true"));
  expect(fold().textContent).toContain("it failed before recording anything");
  expect(within(details()!).getByRole("table", { name: "Attempts" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();                           // its actions stay in its header
  cleanup();

  show({
    ...ANALYSIS, experiment: state(NAME, { state: "not started", blocked_by: "setup" }), record: null,
    steps: [{ ...SETUP, step: state("setup", { state: "failed" }), record: null }],
  }, null);
  await screen.findByRole("link", { name: "View setup log" });
  expect(fold().getAttribute("aria-expanded")).toBe("true");
  expect(fold().textContent).toContain("a setup prerequisite failed");
  cleanup();

  // One that failed after it recorded: its numbers and log are in sight, its run details stay closed.
  show({ ...ANALYSIS, experiment: state(NAME, { state: "failed (exit 1)" }) });
  await within(await screen.findByRole("table", { name: "Metrics" })).findByText("0.712");
  expect(fold().getAttribute("aria-expanded")).toBe("false");
});

/** What its session says it goes through: a pass over 157 batches, two steps and a hook each. */
const PLAN = event("session.plan", 3, {
  iterations: 157, epochs: 1, setup: ["trained_model"], pre_iteration: [], steps: ["forward", "segmentation_scores"],
  post_iteration: ["data_recorder"], teardown: ["trained_model"],
});
const stages = () => screen.queryByRole("group", { name: "Its progress by stage" });

test("while it runs, where it stands among its stages is in sight: its milestones, and what it runs now", async () => {
  show({ ...ANALYSIS, experiment: state(NAME, { state: "running", live: true }), record: null }, [
    PLAN, event("session.progress", 4, { iteration: 57, per_second: 2, stage: "Running step segmentation_scores", phase: "step", component: "segmentation_scores" }),
  ]);
  const strip = within(await screen.findByRole("group", { name: "Its progress by stage" }));
  expect(details()).toBeNull();                                                                 // in sight, not folded
  expect(strip.getByLabelText("What it runs now").textContent).toBe("batch 57 of 157 · segmentation_scores");
  expect(strip.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("batch 57 of 157 · segmentation_scores");
  expect(strip.getByLabelText("What each batch runs").textContent).toBe("each batch: forward › segmentation_scores › data_recorder");
  expect(strip.getByText("pass over the data · 157 batches")).toBeTruthy();
  expect(screen.queryByText(/^iteration 57/)).toBeNull();                                       // not by iteration
});

test("once it ended, the stages it went through are with its run details, and where it failed is said", async () => {
  show(ANALYSIS, [...RECORDED, PLAN, event("run.finished", 5, { status: "ok" })]);
  await screen.findByRole("heading", { name: "Recorded" });
  expect(stages()).toBeNull();
  fireEvent.click(fold());
  expect(within(await within(details()!).findByRole("group", { name: "Its progress by stage" })).getByLabelText("What it runs now").textContent)
    .toBe("done · 157 batches");
  cleanup();

  show({ ...ANALYSIS, experiment: state(NAME, { state: "failed (exit 1)" }), record: { exit_status: 1 } }, [
    ...RECORDED, PLAN, event("session.progress", 4, { iteration: 0, per_second: null, stage: "Setting up trained_model", phase: "setup", component: "trained_model" }),
    event("run.finished", 5, { status: "failed", error: "boom" }),
  ]);
  await screen.findByRole("heading", { name: "Recorded" });
  const strip = within(await within(details()!).findByRole("group", { name: "Its progress by stage" }));
  expect(strip.getByLabelText("What it runs now").textContent).toBe("failed in setup: trained_model");
  cleanup();

  // One that failed having said only its plan: that it failed, nowhere named.
  show({ ...ANALYSIS, experiment: state(NAME, { state: "failed (exit 1)" }), record: { exit_status: 1 } },
    [...RECORDED, PLAN, event("run.finished", 5, { status: "failed", error: "boom" })]);
  await screen.findByRole("heading", { name: "Recorded" });
  expect(within(await within(details()!).findByRole("group", { name: "Its progress by stage" })).getByLabelText("What it runs now").textContent)
    .toBe("failed");
});

test("an analysis whose checkpoint is not known is titled by its own name", async () => {
  show({ ...ANALYSIS, analysed: null });
  expect(await screen.findByRole("heading", { name: `Analysis: ${NAME}` })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /^Analysed launch / })).toBeNull();
  expect(screen.getByRole("link", { name: "Its launch m" })).toBeTruthy();
});

test.each<[string, Model<"ExperimentDetail">["kind"]]>([["a training experiment", "training"], ["one of no known kind", null]])(
  "%s has its page as before: its name as title, its parts in tabs, no fold", async (_, kind) => {
    show({ ...ANALYSIS, kind });
    expect(await screen.findByRole("heading", { name: NAME })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^Metrics/, selected: true })).toBeTruthy();
    for (const name of TABS) expect(screen.getByRole("tab", { name })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run details" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Recorded" })).toBeNull();
    expect(screen.getByRole("button", { name: "View config" })).toBeTruthy();
    expect(await screen.findByText("loss (iteration 41502)")).toBeTruthy();                      // its figures in sight
  });
