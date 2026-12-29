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

const NAME = "run/demo/000";
const BASE = `/api/v1/missions/m/experiments/${NAME}`;

function state(name: string, more: Partial<Model<"ExperimentState">> = {}): Model<"ExperimentState"> {
  return {
    name, values: "", variant: null, settings: [], state: "done", detail: "", attempt: null, live: false, in_queue: false,
    waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: null, ...more,
  };
}

const SETUP: Model<"ExperimentStep"> = { step: state("setup", { state: "built" }), record: { status: "built", node: "setup" }, log: "logs/setup/1.out" };
const PREPARE: Model<"ExperimentStep"> = { step: state("prepare-d", { state: "prepared" }), record: null, log: null };

const DETAIL: Model<"ExperimentDetail"> = {
  warnings: [],
  host: { transport: "ssh", name: "cluster" } as Model<"Host">,
  experiment: state(NAME, { attempt: 2, values: "lr=0.1" }),
  record: { exit_status: 0 },
  config: { lr: 0.1 },
  config_text: "lr: 0.1\n",
  attempts: [1, 2].map((attempt) => ({ attempt, job_ref: String(attempt), log: `logs/${attempt}.out` })),
  checkpoints: [],
  steps: [SETUP, PREPARE],
  kind: "training",
  analysed: null,
};

const NOT_STARTED: Model<"ExperimentDetail"> = {
  ...DETAIL,
  experiment: state(NAME, { state: "not started", detail: "setup failed (no conda); see: naavik logs m setup", blocked_by: "setup", attempt: 1 }),
  record: null,
  steps: [{ ...SETUP, step: state("setup", { state: "failed" }), record: null }],
};

const RUNS: Model<"RunSummary">[] = [
  ["r2", "failed", NAME, 2] as const, ["r1", "failed", NAME, 1] as const, ["r0", "done", "run/other/000", 1] as const,
].map(([run_id, runState, task, attempt]) => ({
  run_id, state: runState, started: "2026-12-03T09:00:00Z", host: "cluster", code: null, launch: { task, attempt },
}));

function show(detail: Model<"ExperimentDetail">) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "1", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === BASE) return json(detail);
    if (url.pathname === "/api/v1/missions/m") return json({
      warnings: [], problem: null, host: detail.host,
      mission: { mission: "m", created: null, status: "submitted", attempts: [] },
      experiments: [detail.experiment], steps: detail.steps.map(({ step, log }) => ({ ...step, log })),
    });
    if (url.pathname === "/api/v1/missions/m/runs") return json({ warnings: [], items: RUNS, where: "cluster:/m/run_records", problems: ["one could not be read"] });
    if (url.pathname === "/api/v1/missions/m/runs/r2") return json({ summary: RUNS[0], record: {}, events: [], ranks: {}, config: { lr: 0.1 }, checkpoints: [], problems: [] });
    if (url.pathname === "/api/v1/missions/m/runs/r1/diff/r2")
      return json({ left: "r1", right: "r2", code: null, config: [{ key: "lr", left: 0.1, right: 0.2, in_left: true, in_right: true }], environment: [], ranks: [], not_compared: [] });
    return json({ code: "not_found", message: "not there", problems: [] }, 404);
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
  const outputs = () => bridge.asked.filter((url) => url.pathname.endsWith("/output"));
  return { outputs, sent: bridge.sent };
}

const selectedTab = (name: string | RegExp) => screen.getByRole("tab", { name, selected: true });

test("an experiment shows its run log and links to each setup prerequisite", async () => {
  const { outputs } = show(DETAIL);
  const setup = await screen.findByRole("group", { name: "Setup prerequisites" });
  expect(within(setup).getByRole("link", { name: "Setup · built" }).getAttribute("href")).toBe("/launches/m?setup=setup");
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }));
  await waitFor(() => expect(outputs().map((url) => url.pathname)).toEqual([`${BASE}/output`]));
  expect(outputs()[0]!.searchParams.get("attempt")).toBe("2");
  fireEvent.click(within(setup).getByRole("link", { name: "Prepare-d · prepared" }));
  const phase = await screen.findByRole("region", { name: "Setup" });
  expect(within(phase).getByRole("heading", { name: "Setup log · prepare-d" })).toBeTruthy();
  expect(within(phase).getByText("No log recorded for this step.")).toBeTruthy();
});

test("a failed experiment is retried by itself from its page; one that succeeded offers no retry", async () => {
  const { sent } = show({ ...DETAIL, experiment: state(NAME, { state: "failed (exit 1)", attempt: 1 }), record: { exit_status: 1 } });
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(sent.some((item) => item.url.pathname === "/api/v1/operations/resume/prepare")).toBe(true));
  expect(sent.find((item) => item.url.pathname === "/api/v1/operations/resume/prepare")?.body)
    .toEqual({ mission: "m", experiments: [NAME], restart: true });
  cleanup();
  show(DETAIL);
  await screen.findByRole("button", { name: "View config" });
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("an experiment blocked by setup links directly to that step's log on the mission", async () => {
  const { outputs } = show(NOT_STARTED);
  const reason = await screen.findByText(/setup failed \(no conda\)/);
  expect(selectedTab("Logs")).toBeTruthy();
  expect(screen.getByText("Never started: setup did not complete.")).toBeTruthy();
  expect(outputs()).toEqual([]);
  // Why is said once.
  expect(screen.getAllByText(/setup failed \(no conda\)/)).toEqual([reason]);

  fireEvent.click(screen.getByRole("link", { name: "View setup log" }));
  const phase = await screen.findByRole("region", { name: "Setup" });
  expect(document.activeElement).toBe(phase);
  expect(within(phase).getByRole("button", { name: "Hide log for setup", expanded: true })).toBeTruthy();
  await waitFor(() => expect(outputs().map((url) => url.pathname)).toEqual(["/api/v1/missions/m/experiments/setup/output"]));
  expect(outputs()[0]!.searchParams.get("attempt")).toBeNull();
});

test("one that succeeded without events is not said to have ended before its session", async () => {
  show(DETAIL);
  expect(await screen.findByText("No session events recorded")).toBeTruthy();
  expect(screen.queryByText("Ended before the session started")).toBeNull();
  expect(selectedTab(/Metrics/)).toBeTruthy();
});

test("an experiment without steps shows only its run's log", async () => {
  const { outputs } = show({ ...DETAIL, steps: [] });
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }));
  expect(screen.queryByRole("group", { name: "Setup prerequisites" })).toBeNull();
  await waitFor(() => expect(outputs().map((url) => url.pathname)).toEqual([`${BASE}/output`]));
});

test("the run's record and each step's are under their own headings", async () => {
  show(DETAIL);
  fireEvent.click(await screen.findByRole("tab", { name: "Record" }));
  expect(within(await screen.findByRole("region", { name: "Record of Run" })).getByText(/exit_status/)).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Record of Setup" })).getByText(/"node": "setup"/)).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Record of Prepare-d" })).getByText("No record written")).toBeTruthy();
});

test("its config is apart from the tabs of what changes", async () => {
  show(DETAIL);
  const config = await screen.findByRole("button", { name: "View config" });
  const host = screen.getByText("cluster", { exact: true }).parentElement;
  expect(host?.nextElementSibling).toBe(config);
  fireEvent.click(config);
  expect(await screen.findByRole("dialog", { name: "Config, fixed at launch" })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Config" })).toBeNull();
});

test("its note's editor shows only when asked for", async () => {
  show(DETAIL);
  fireEvent.click(await screen.findByRole("button", { name: "Add note" }));
  expect(screen.getByLabelText("Note")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByLabelText("Note")).toBeNull();
});

test("its record tab lists its runs, says where they disagree with the mission, and compares two", async () => {
  show(DETAIL);
  fireEvent.click(await screen.findByRole("tab", { name: "Record" }));
  const table = await screen.findByRole("table", { name: "Run records" });
  expect(within(table).queryByText("r0")).toBeNull();                      // another experiment's
  expect(within(table).getByRole("link", { name: "r2" }).getAttribute("href")).toBe("/launches/m/runs/r2");
  expect(screen.getByText("the launch says it is done; the run record r2 says failed")).toBeTruthy();
  expect(screen.getByText("one could not be read")).toBeTruthy();
  for (const id of ["r1", "r2"]) fireEvent.click(screen.getByLabelText(`compare ${id}`));
  fireEvent.click(screen.getByRole("link", { name: "Compare" }));
  expect(within(await screen.findByRole("table", { name: "Config" })).getByText("lr")).toBeTruthy();
});

test("a run of a mission links back to its experiment", async () => {
  show(DETAIL);
  fireEvent.click(await screen.findByRole("tab", { name: "Record" }));
  fireEvent.click(await screen.findByRole("link", { name: "r2" }));
  expect((await screen.findByRole("link", { name: "Back to Experiment demo/000" })).getAttribute("href")).toBe(`/launches/m/experiments/${NAME}`);
});

test("an experiment with checkpoints links to its launch's run tree, its newest selected", async () => {
  const checkpoints = [2, 4].map((iteration) => ({ path: `/runs/iteration_${iteration}`, iteration, total_iterations: 4 }));
  show({ ...DETAIL, checkpoints });
  fireEvent.click(await screen.findByRole("tab", { name: /Checkpoints and attempts/ }));
  const link = await screen.findByRole("link", { name: "Analyse" });
  const target = new URL(link.getAttribute("href")!, "http://x");
  expect(target.pathname).toBe("/launches/m");
  expect(target.searchParams.get("analyseExperiment")).toBe(NAME);
});

test("an experiment without checkpoints offers no analysis", async () => {
  show(DETAIL);
  fireEvent.click(await screen.findByRole("tab", { name: /Checkpoints and attempts/ }));
  await screen.findByText("no checkpoints yet");
  expect(screen.queryByRole("link", { name: "Analyse" })).toBeNull();
});

/** A complete checkpoint of the experiment on its host. */
const SAVED: Model<"ExperimentCheckpoint"> = { path: "/scratch/m/checkpoints/100", iteration: 100, total_iterations: 500 };

test("a stopped experiment without a checkpoint is restarted from its page: it runs again from its config", async () => {
  const { sent } = show({ ...DETAIL, experiment: state(NAME, { state: "cancelled", attempt: 3 }) });
  fireEvent.click(await screen.findByRole("button", { name: "Restart" }));
  await waitFor(() => expect(sent.find((item) => item.url.pathname === "/api/v1/operations/resume/prepare")?.body)
    .toEqual({ mission: "m", experiments: [NAME], restart: true }));
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
});

test("an active experiment is cancelled by itself from its page, and a cancelled one resumed; one that ended offers neither", async () => {
  const prepared = (sent: ReturnType<typeof show>["sent"], kind: string) =>
    sent.find((item) => item.url.pathname === `/api/v1/operations/${kind}/prepare`)?.body;
  let { sent } = show({ ...DETAIL, experiment: state(NAME, { state: "running", in_queue: true, attempt: 2 }) });
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(prepared(sent, "cancel")).toEqual({ mission: "m", experiments: [NAME] }));
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  cleanup();

  ({ sent } = show({ ...DETAIL, checkpoints: [SAVED], experiment: state(NAME, { state: "cancelled", attempt: 2 }) }));
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  await waitFor(() => expect(prepared(sent, "resume")).toEqual({ mission: "m", experiments: [NAME] }));
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  cleanup();

  show(DETAIL);
  await screen.findByRole("button", { name: "View config" });
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
});

test("two of its runs compared go back to it, as the trail does, and up to their launch", async () => {
  show(DETAIL);
  fireEvent.click(await screen.findByRole("tab", { name: "Record" }));
  await screen.findByRole("table", { name: "Run records" });
  for (const id of ["r1", "r2"]) fireEvent.click(screen.getByLabelText(`compare ${id}`));
  fireEvent.click(screen.getByRole("link", { name: "Compare" }));
  await screen.findByRole("table", { name: "Config" });
  expect((await screen.findByRole("link", { name: "Back to Experiment demo/000" })).getAttribute("href")).toBe(`/launches/m/experiments/${NAME}`);
  const up = screen.getByRole("link", { name: /^Up to / });
  expect([up.textContent, up.getAttribute("href")]).toEqual(["Up to Launch m", "/launches/m"]);
  fireEvent.click(up);
  // The launch is on the trail, before the experiment: the trail goes back there.
  const trail = screen.getByRole("navigation", { name: "Trail" });
  await waitFor(() => expect(trail.querySelector("[aria-current]")?.textContent).toBe("Launch m"));
});
