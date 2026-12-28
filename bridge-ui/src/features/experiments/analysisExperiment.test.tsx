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

test("an analysis's page is titled by the run and checkpoint it analysed, and links to the launch analysed and its own", async () => {
  show(ANALYSIS);
  expect(await screen.findByRole("heading", { name: "Analysis: coco/000 at iteration 41502" })).toBeTruthy();
  expect(screen.getByLabelText("Its own name").textContent).toBe(NAME);
  expect(screen.getByRole("link", { name: `Analysed launch ${TRAINING}` }).getAttribute("href")).toBe(`/launches/${TRAINING}`);
  expect(screen.getByRole("link", { name: "Its launch m" }).getAttribute("href")).toBe("/launches/m");
  expect(screen.getByText("cluster", { exact: true }).parentElement!.textContent).toContain("attempt 1");   // how it stands, as on any experiment
  expect(screen.getByText("done")).toBeTruthy();
});

/** A quantity the analysis recorded at 157 batches, with no combine unless `more` says one. */
function quantity(name: string, more: Partial<Model<"AnalysisQuantityView">> = {}): Model<"AnalysisQuantityView"> {
  return {
    name, kind: "scalar", axis: null, entries: [], role: "sample", fields: ["mean", "sum", "min", "max", "last"], weight: null, weighs: [],
    analyses: 1, axes: [], combine: null, combine_source: null, combines: ["mean", "sum", "min", "max", "last", "concat"], sample_axis: null,
    batches: 157, session_file: "configs/probe.yaml", ...more,
  };
}

/** A value as the run's listing says it, recorded at every one of 157 batches unless `more` says otherwise. */
function listed(name: string, more: Partial<Model<"QuantityView">> = {}): Model<"QuantityView"> {
  return {
    name, kind: "scalar", sessions: 1, recordings: 157, first_iteration: 1, last_iteration: 157, shape: null, dtype: null, columns: null, view: null,
    views: ["line"], recorded_at: [[1, 157, 1]], ...more,
  };
}

const LISTED = [
  listed("geometry/dice"), listed("geometry/iou"), listed("acc"),
  listed("masks", { kind: "tensor", recordings: 2, first_iteration: 80, last_iteration: 157, shape: [2, 2], recorded_at: [[80, 157, 77]] }),
];
const field = (name: string, more: object = {}) => ({ name, kind: "measure", of: "value", ordered: false, values: [], axes: [], fields: [], combine: null, ...more });
const FIELDS = [
  field("batch", { kind: "coordinate", of: "place", ordered: true }), field("metric", { kind: "coordinate", of: "entries", values: ["dice", "iou"], axes: ["metric"] }),
  field("acc"), field("geometry", { of: "entries", values: ["dice", "iou"], axes: ["metric"] }),
];

/** The run's page with what it recorded: `LISTED`; `asked`: each chart asked for; `chosen`: each combine changed. */
function showRecorded(detail = ANALYSIS, events = RECORDED, combine?: () => Response) {
  const asked: { measures: { quantity: string; entry?: string | null }[]; keep: string[] }[] = [];
  const chosen: unknown[] = [];
  show(detail, events, (url, sent) => {
    const { pathname, searchParams } = url;
    const body = sent.body as never;
    if (pathname === "/api/v1/presentation/experiment/quantities") return json(LISTED);
    if (pathname === "/api/v1/presentation/experiment/chart-fields") return json({ fields: FIELDS });
    if (pathname === "/api/v1/presentation/chart-check") {
      const placed = Object.values((body as { placed: Record<string, { coordinate?: string; measure?: { quantity: string; entry?: string } }> }).placed);
      const measures = placed.flatMap((each) => (each.measure ? [{ field: null, entry: null, change: null, distance: "l2", ...each.measure, name: each.measure.quantity }] : []));
      return json({ complete: measures.length > 0 && placed.length === 2, form: "lines", measures, keep: ["batch"], reason: "place a measure", offers: [] });
    }
    if (pathname === "/api/v1/presentation/experiment/chart") {
      asked.push(body);
      return json({ measures: (body as { measures: object[] }).measures, keep: ["batch"], bins: null, along: "batch", repeats: "newest", notes: [], ranges: [[0.1, 0.9]],
        coordinates: [{ name: "batch", of: "place", ordered: true, values: [1, 2], treatment: "kept", held: null }],
        series: [{ name: "dice", settings: {}, histogram: null, points: [1, 2].map((at) => ({ at: [at], place: null, measures: [{ analyses: 1, mean: at / 4, deviation: null, low: at / 4, high: at / 4 }] })) }] });
    }
    if (pathname === "/api/v1/presentation/analysis/combine") { chosen.push(body); return json({ items: [] }); }
    // How it is combined is read of the run itself, as its charts are.
    if (searchParams.get("mission") !== "m" || searchParams.get("experiment") !== NAME) return undefined;
    if (pathname === "/api/v1/presentation/experiment/combine") {
      return combine?.() ?? json([quantity("geometry", { kind: "family", axis: "metric", combine: "mean", combine_source: "override" }), quantity("acc"),
        quantity("masks", { kind: "tensor" })]);
    }
    if (pathname === "/api/v1/presentation/experiment/values") {
      const entry = searchParams.get("entry");
      return json({ quantity: "geometry", field: "mean", role: "sample", repeats: "newest", axis: "metric", along: "iteration", notes: [],
        cells: [{ value: 0.712, samples: 157, low: 0.21, high: 0.97, nonfinite: 0, missing_weight: 0, entry }] });
    }
    return undefined;
  });
  return { asked, chosen };
}

const leaf = (name: string) => screen.getByRole("treeitem", { name });

test("what it recorded is a tree of the values' names, each leaf with the batches that recorded it", async () => {
  showRecorded();
  await screen.findByRole("tree", { name: "What it recorded" });
  expect(TABS.map((name) => screen.queryByRole("tab", { name }))).toEqual(TABS.map(() => null));
  expect(screen.getAllByRole("treeitem").map((each) => [each.getAttribute("aria-label"), each.getAttribute("aria-level")])).toEqual([
    ["coco/000", "1"], ["geometry", "2"], ["geometry/dice", "3"], ["geometry/iou", "3"], ["acc", "2"], ["masks", "2"]]);
  const batches = (name: string) => within(screen.getByRole("group", { name: `${name}: its batches` }));
  expect(batches("masks").getByText("masks at batch 80")).toBeTruthy();
  expect(batches("masks").getByText("masks at batch 157")).toBeTruthy();
  expect(batches("masks").queryByText("masks at batch 81")).toBeNull();
  expect(batches("masks").getByText("tensor 2")).toBeTruthy();
  expect(batches("acc").getByText("157")).toBeTruthy();
  expect(screen.getByLabelText("How the run stands").textContent).toBe("done");
  // A branch closed stands for its values; opened again, they are back.
  fireEvent.click(leaf("geometry"));
  expect(screen.queryByRole("treeitem", { name: "geometry/dice" })).toBeNull();
  expect(leaf("geometry").textContent).toContain("geometry +2");
  expect(batches("geometry").getByText("157")).toBeTruthy();
  fireEvent.keyDown(leaf("geometry"), { key: "Enter" });
  expect(leaf("geometry/dice")).toBeTruthy();
});

test("a leaf clicked is charted by batch with how it is combined; several stay open; clicked again it goes", async () => {
  const { asked, chosen } = showRecorded();
  await screen.findByRole("tree", { name: "What it recorded" });
  await waitFor(() => expect((screen.getByRole("button", { name: "Add chart" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(leaf("geometry/dice"));
  expect(leaf("geometry/dice").getAttribute("aria-selected")).toBe("true");
  const chart = within(await screen.findByRole("region", { name: "geometry[dice] vs batch" }));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toMatchObject({ measures: [{ quantity: "geometry", entry: "dice" }], keep: ["batch"] });   // an entry of its family
  expect((await chart.findByLabelText("geometry/dice: mean")).textContent).toContain("0.712");
  expect(chart.getByLabelText("geometry/dice: mean").textContent).toContain("n 157 · min 0.21 · max 0.97");
  fireEvent.click(chart.getByRole("button", { name: "geometry: remove override" }));
  await waitFor(() => expect(chosen).toEqual([
    { session_file: "configs/probe.yaml", quantity: "geometry", combine: "none", weight: null, sample_axis: null, present: false }]));

  fireEvent.click(leaf("acc"));
  const plain = within(await screen.findByRole("region", { name: "acc vs batch" }));
  expect((plain.getByRole("combobox", { name: "acc: combine over batches" }) as HTMLInputElement).value).toBe("none");
  expect(plain.queryByLabelText(/^acc: (mean|sum|min|max|last|concat)$/)).toBeNull();                       // no strategy: no result
  expect(screen.getByRole("region", { name: "geometry[dice] vs batch" })).toBeTruthy();
  fireEvent.click(leaf("geometry/dice"));
  expect(screen.queryByRole("region", { name: "geometry[dice] vs batch" })).toBeNull();
  expect(screen.getByRole("region", { name: "acc vs batch" })).toBeTruthy();
  // A tensor: its viewer, by batch.
  fireEvent.click(leaf("masks"));
  const masks = within(await screen.findByRole("region", { name: "masks by batch" }));
  expect(masks.getByRole("combobox", { name: "masks: combine over batches" })).toBeTruthy();
});

test("Add chart places fields along the batch, not along training", async () => {
  const { asked } = showRecorded();
  const add = await screen.findByRole("button", { name: "Add chart" });
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(add);
  const dialog = within(await screen.findByRole("dialog", { name: "Add chart" }));
  expect(dialog.getByRole("group", { name: "Batches" })).toBeTruthy();
  expect(dialog.queryByRole("group", { name: "Training" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Put batch in x" }));
  fireEvent.click(dialog.getByRole("button", { name: "Put acc in y" }));
  expect(dialog.queryByRole("combobox", { name: "y: transform" })).toBeNull();                               // no checkpoint to change from
  await waitFor(() => expect((dialog.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  expect(await screen.findByRole("region", { name: "acc vs batch" })).toBeTruthy();
  await waitFor(() => expect(asked.at(-1)).toMatchObject({ measures: [{ quantity: "acc" }], keep: ["batch"] }));
  expect(leaf("acc").getAttribute("aria-selected")).toBe("false");                                           // not the leaf's own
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

test("how a chart's value is combined is there while the run goes on, and where it could not be read the chart says why", async () => {
  showRecorded({ ...ANALYSIS, experiment: state(NAME, { state: "running", live: true }), record: null });
  await screen.findByRole("tree", { name: "What it recorded" });
  await waitFor(() => expect((screen.getByRole("button", { name: "Add chart" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(leaf("geometry/dice"));
  const chart = within(await screen.findByRole("region", { name: "geometry[dice] vs batch" }));
  expect(await chart.findByRole("combobox", { name: "geometry: combine over batches" })).toBeTruthy();
  cleanup();

  showRecorded(ANALYSIS, RECORDED, () => json({ code: "host_unreachable", message: "cluster does not answer", problems: [] }, 409));
  await screen.findByRole("tree", { name: "What it recorded" });
  await waitFor(() => expect((screen.getByRole("button", { name: "Add chart" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(leaf("geometry/dice"));
  const refused = within(await screen.findByRole("region", { name: "geometry[dice] vs batch" }));
  expect(await refused.findByText("How geometry is combined over batches could not be read: cluster does not answer")).toBeTruthy();
});

test("a chart of two values has how each is combined", async () => {
  showRecorded();
  await screen.findByRole("tree", { name: "What it recorded" });
  await waitFor(() => expect((screen.getByRole("button", { name: "Add chart" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(leaf("acc"));
  fireEvent.click(await screen.findByRole("button", { name: "Edit acc vs batch" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Edit chart" }));
  fireEvent.click(dialog.getAllByRole("button", { name: /^Put geometry.* in x$/ })[0]!);
  await waitFor(() => expect((dialog.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(dialog.getByRole("button", { name: "Apply" }));
  expect(await screen.findByRole("combobox", { name: "acc: combine over batches" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "geometry: combine over batches" })).toBeTruthy();
});

test("its log is folded: closed at first, remembered open, and open by itself when the run failed", async () => {
  const log = () => screen.getByRole("button", { name: "Log" });
  show(ANALYSIS);
  await screen.findByRole("heading", { name: "Recorded" });
  expect(log().getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("region", { name: "Log" })).toBeNull();
  fireEvent.click(log());
  expect(screen.getByRole("region", { name: "Log" })).toBeTruthy();
  expect(fold().getAttribute("aria-expanded")).toBe("false");                                   // Run details are a fold of their own
  cleanup();
  show(ANALYSIS);
  await screen.findByRole("heading", { name: "Recorded" });
  expect(log().getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(log());
  cleanup();

  show({ ...ANALYSIS, experiment: state(NAME, { state: "failed (exit 1)" }) });
  await screen.findByRole("heading", { name: "Recorded" });
  expect(log().getAttribute("aria-expanded")).toBe("true");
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
  await screen.findByRole("heading", { name: "Recorded" });
  await waitFor(() => expect(screen.queryByText("Ended before the session started")).toBeNull());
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
