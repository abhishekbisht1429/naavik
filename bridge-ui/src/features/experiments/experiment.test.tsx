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
    name, values: "", variant: null, state: "done", detail: "", attempt: null, live: false, in_queue: false,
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

function show(detail: Model<"ExperimentDetail">, more: (url: URL) => Response | undefined = () => undefined) {
  const bridge = fakeBridge((url) => {
    const answered = more(url);
    if (answered) return answered;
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
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/missions/m/experiments/${NAME}`] }) });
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
  return { outputs, router };
}

const selectedTab = (name: string | RegExp) => screen.getByRole("tab", { name, selected: true });

test("an experiment shows its run log and links to each setup prerequisite", async () => {
  const { outputs } = show(DETAIL);
  const setup = await screen.findByRole("group", { name: "Setup prerequisites" });
  expect(within(setup).getByRole("link", { name: "Setup · built" }).getAttribute("href")).toBe("/missions/m?setup=setup");
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }));
  await waitFor(() => expect(outputs().map((url) => url.pathname)).toEqual([`${BASE}/output`]));
  expect(outputs()[0]!.searchParams.get("attempt")).toBe("2");
  fireEvent.click(within(setup).getByRole("link", { name: "Prepare-d · prepared" }));
  const phase = await screen.findByRole("region", { name: "Setup" });
  expect(within(phase).getByRole("heading", { name: "Setup log · prepare-d" })).toBeTruthy();
  expect(within(phase).getByText("No log recorded for this step.")).toBeTruthy();
});

test("an experiment blocked by setup links directly to that step's log on the mission", async () => {
  const { outputs } = show(NOT_STARTED);
  const reason = await screen.findByText(/setup failed \(no conda\)/);
  expect(selectedTab("Logs")).toBeTruthy();
  expect(screen.getByText("It never started: setup did not complete.")).toBeTruthy();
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
  expect(await screen.findByText("its session recorded no events")).toBeTruthy();
  expect(screen.queryByText("It ended before its session started")).toBeNull();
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
  expect(within(screen.getByRole("region", { name: "Record of Prepare-d" })).getByText("it wrote no record")).toBeTruthy();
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
  expect(within(table).getByRole("link", { name: "r2" }).getAttribute("href")).toBe("/missions/m/runs/r2");
  expect(screen.getByText("the mission says it is done; the run record r2 says failed")).toBeTruthy();
  expect(screen.getByText("one could not be read")).toBeTruthy();
  for (const id of ["r1", "r2"]) fireEvent.click(screen.getByLabelText(`compare ${id}`));
  fireEvent.click(screen.getByRole("link", { name: "Compare" }));
  expect(within(await screen.findByRole("table", { name: "Config" })).getByText("lr")).toBeTruthy();
});

test("a run of a mission links back to its experiment", async () => {
  show(DETAIL);
  fireEvent.click(await screen.findByRole("tab", { name: "Record" }));
  fireEvent.click(await screen.findByRole("link", { name: "r2" }));
  expect((await screen.findByRole("link", { name: `← m ${NAME}` })).getAttribute("href")).toBe(`/missions/m/experiments/${NAME}`);
});

test("an experiment's checkpoints are analysed from its page, its newest picked first, on the host it ran on", async () => {
  const checkpoints = [2, 4].map((iteration) => ({ path: `/runs/iteration_${iteration}`, iteration, total_iterations: 4 }));
  const { router } = show({ ...DETAIL, checkpoints }, (url) => {
    if (url.pathname === "/api/v1/configs") {
      return json([{ path: "configs/analysis.yaml", problem: null, session_type: "analysis" },
                   { path: "configs/train.yaml", problem: null, session_type: "training" }]);
    }
    if (url.pathname === "/api/v1/missions") {
      return json({ items: [{ mission: "m", launched_with_host: "gpu-box" }, { mission: "m2", launched_with_host: "other" }],
                    next_cursor: null, unreachable_hosts: [], warnings: [] });
    }
    return undefined;
  });
  fireEvent.click(await screen.findByRole("tab", { name: /Checkpoints and attempts/ }));
  const analyse = await screen.findByRole("group", { name: "Analyse its checkpoints" });
  expect(within(analyse).getByRole("button", { name: "Analyse picked (1)" })).toHaveProperty("disabled", true);
  expect(within(analyse).queryByRole("button", { name: "Analyse when it ends" })).toBeNull();   // the mission's, not here
  fireEvent.click(within(analyse).getByRole("combobox", { name: "Analyse with the session file" }));
  expect(screen.queryByRole("option", { name: "configs/train.yaml", hidden: true })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: "configs/analysis.yaml", hidden: true }));
  fireEvent.click(await within(analyse).findByRole("link", { name: "Analyse picked (1)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/mission-files/new"));
  expect(router.state.location.search).toMatchObject({
    from: "configs/analysis.yaml", analyse: "m", picks: { [NAME]: [4] }, host: "gpu-box" });
});

test("an experiment without checkpoints offers no analysis", async () => {
  show(DETAIL);
  fireEvent.click(await screen.findByRole("tab", { name: /Checkpoints and attempts/ }));
  await screen.findByText("no checkpoints yet");
  expect(screen.queryByRole("group", { name: "Analyse its checkpoints" })).toBeNull();
});
