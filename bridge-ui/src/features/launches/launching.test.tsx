/** A mission's page while its launch has not recorded its end. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { event, fakeBridge, json, message } from "../../api/testing";
import { routeTree } from "../../app/router";

afterEach(cleanup);

type Row = Model<"ExperimentState">;
const experiment: Row = {
  name: "run/seeds/000", values: "", variant: null, settings: [], state: "not submitted yet", detail: "", attempt: 1,
  live: false, in_queue: false, waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: null,
};
const setup: Row = { ...experiment, name: "setup", state: "running", location: "login", log: "logs/setup/login.out" };

/** A stream left open: a closed one is asked again. */
function followed(events: ReturnType<typeof event>[]): Response {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(message("events", "1", { events, reset: false })));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function open(state: string, launch_notice: string | null, events: ReturnType<typeof event>[] = [],
  { run = experiment, steps = [setup], stages = {}, releases = {}, attempts = [] }: {
    run?: Row; steps?: Row[]; stages?: Model<"MissionStatus">["setup_stages"];
    releases?: Model<"MissionStatus">["setup_releases"]; attempts?: Model<"LaunchAttempt">[];
  } = {}) {
  const mission = { mission: "m1", created: null, host: null, launched_with_host: null, batch_dir: null, description: null,
                    experiment_count: 1, status: state === "succeeded" || state === "running" ? "submitted" : "submitting",
                    error: null, origin: "local", submitted_from: null, now: null,
                    state, active: null, experiment_states: null, problem: null, launch_notice, attempts, campaign: null,
                    source_missions: [] };
  const bridge = fakeBridge((url: URL) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/missions/m1") {
      return json({ warnings: [], mission, host: { transport: "local", name: "here" }, problem: null,
        experiments: [run], steps, setup_stages: stages, setup_releases: releases });
    }
    if (url.pathname === "/api/v1/missions/m1/events") {
      const types = url.searchParams.get("types") ?? "";
      return followed(events.filter((item) =>
        types.split(",").some((type) => type.endsWith("*") ? item.type.startsWith(type.slice(0, -1)) : type === item.type)));
    }
    if (url.pathname.endsWith("/output")) return followed([]);
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/launches/m1"] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return bridge;
}

const LINES = [event("mission.launch_progress", 1, { text: "staging commit abc" }),
               event("mission.launch_progress", 2, { text: "building the environment" })];

test("while it is launching it says so, and its experiments are not pending", async () => {
  open("launching", null);
  expect(await screen.findByText("launching")).toBeTruthy();
  // Its run says so on hover over its link (how it stands, as the launch's status has it).
  fireEvent.mouseEnter(await screen.findByRole("link", { name: "Open experiment run/seeds/000" }));
  expect(await screen.findByText("not submitted yet, attempt 1")).toBeTruthy();
  expect(screen.queryByText(/interrupted/)).toBeNull();
  const timeline = within(screen.getByRole("list", { name: "Mission lifecycle" }));
  expect(timeline.getByRole("button", { name: "Go to Launch, Running" })).toBeTruthy();
  expect(timeline.getByRole("button", { name: "Go to Experiment Run, Pending" })).toBeTruthy();
});

test("an interrupted launch says where it was and what to do", async () => {
  open("submit_interrupted", "It was at setup.\nlaunch it again as a new mission.");
  expect(await screen.findByText("Its launch was interrupted")).toBeTruthy();
  expect(screen.getByText(/It was at setup/)).toBeTruthy();
});

test("one that cannot be told is not called interrupted", async () => {
  open("launching_or_interrupted", "That cannot be told from here.");
  expect(await screen.findByText("Its launch may have been interrupted")).toBeTruthy();
  expect(screen.getByText("launching or interrupted")).toBeTruthy();
});

test("while it launches, its lines show", async () => {
  open("launching", null, LINES);
  expect(await screen.findByText("building the environment")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Events" })).queryByText("building the environment")).toBeNull();
});

test("a launch that ended is folded, and shows why it failed when opened", async () => {
  open("submit_failed", null, [...LINES, event("mission.launch_ended", 3, { status: "failed", error: "pip broke" })]);
  fireEvent.click(await screen.findByRole("button", { name: "Show launch log", expanded: false }));
  expect(screen.getByText("staging commit abc")).toBeTruthy();
  expect(screen.getByText("pip broke")).toBeTruthy();
});

test("a mission shows its phases in order even without a recorded launch log", async () => {
  open("succeeded", null);
  expect(await screen.findByRole("heading", { name: "Launch: m1" })).toBeTruthy();
  const expected = ["Events", "Launch", "Setup", "Experiment Run"];
  const headings = screen.getAllByRole("heading").map((item) => item.textContent);
  expect(headings.filter((name) => expected.includes(name ?? ""))).toEqual(expected);
  const launch = screen.getByRole("region", { name: "Launch" });
  expect(within(launch).getByText("Completed")).toBeTruthy();
  expect(within(launch).getByText("No launch log recorded")).toBeTruthy();
});

test("the phase rings navigate independently of the recorded milestones", async () => {
  const submitted = event("mission.submitted", 1, { experiments: [experiment.name], jobs: {} });
  const retried = event("mission.attempt_started", 2, { attempt: 2, experiments: [experiment.name] });
  open("running", null, [submitted, retried], { run: { ...experiment, state: "running" } });
  fireEvent.click(await screen.findByRole("button", { name: "Go to Launch, Completed" }));
  const launch = screen.getByRole("region", { name: "Launch" });
  expect(document.activeElement).toBe(launch);
  fireEvent.click(await within(launch).findByRole("button", { name: "Show launch log" }));
  expect(within(launch).getByText("Submitted 1 experiment as 0 jobs")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Go to Setup, Running" }));
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "Setup" }));
  fireEvent.click(screen.getByRole("button", { name: "Go to Experiment Run, Running" }));
  const run = screen.getByRole("region", { name: "Experiment Run" });
  expect(document.activeElement).toBe(run);
  expect(within(run).getByText("Running")).toBeTruthy();
  expect(await within(run).findByRole("img", { name: "run/seeds/000: running" })).toBeTruthy();      // its status on the run tree
  fireEvent.click(await within(run).findByText("Run events"));
  expect(within(run).getByText("Attempt 2: resubmitted 1 experiment")).toBeTruthy();
  const overview = within(screen.getByRole("region", { name: "Events" }));
  expect(overview.queryByText(/submitted|resubmitted/)).toBeNull();
  expect(overview.getAllByRole("button")).toHaveLength(3);
});

test("the run's history comes first in its phase, apart from the run tree and its analyses", async () => {
  const retried = event("mission.attempt_started", 2, { attempt: 2, experiments: [experiment.name] });
  open("running", null, [retried], { run: { ...experiment, state: "running" } });
  const run = await screen.findByRole("region", { name: "Experiment Run" });
  await within(run).findByText("Run events");
  await within(run).findByRole("heading", { name: "Runs and checkpoints" });
  const order = ["Run history", "Runs and checkpoints"];
  const headings = within(run).getAllByRole("heading").map((item) => item.textContent ?? "");
  expect(headings.filter((name) => order.includes(name))).toEqual(order);
  expect(within(screen.getByRole("region", { name: "Run history" })).getByText("Run events")).toBeTruthy();
});

const doneSetup: Row = { ...setup, state: "done" };
const failedRun: Row = { ...experiment, state: "failed (exit 1)", detail: "CUDA error" };
const RESUMED: Model<"LaunchAttempt"> = {
  attempt: 2, kind: "resume", created: "2026-12-17T07:30:00Z", submitted_from: "workstation", status: "submitted", error: null,
  tasks: { "run/seeds/000": { group: "seeds", index: 0, checkpoint: "/ckpt/500", iteration: 500 } },
  resources: { seeds: { walltime: "01:00:00", cpus: null, memory: null, max_parallel: null } }, overrides: [],
};
const REFUSED: Model<"LaunchAttempt"> = {
  attempt: 3, kind: "resume", created: null, submitted_from: null, status: "failed", error: "submitting it failed: refused",
  tasks: { "run/seeds/000": { group: "seeds", index: 0, checkpoint: null, iteration: null } }, resources: {}, overrides: [],
};

test("failed experiments are retried, each from its latest checkpoint or else its config", async () => {
  const bridge = open("failed", null, [], { run: failedRun, steps: [doneSetup] });
  fireEvent.click(await screen.findByRole("button", { name: "Retry failed (1)" }));
  await waitFor(() => expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/operations/resume/prepare")).toBe(true));
  const asked = bridge.sent.find((item) => item.url.pathname === "/api/v1/operations/resume/prepare");
  expect(asked?.body).toEqual({ mission: "m1", experiments: ["run/seeds/000"], restart: true });
});

test("failed experiments are retried while the launch's other jobs go on, once their own have ended; nothing failed offers no retry", async () => {
  open("running", null, [], { run: failedRun });          // another job of the launch still runs
  expect((await screen.findByRole("button", { name: "Retry failed (1)" })).hasAttribute("disabled")).toBe(false);
  expect(screen.getByRole("button", { name: "Resume" }).hasAttribute("disabled")).toBe(true);         // of the whole launch: waits
  cleanup();
  open("running", null, [], { run: { ...failedRun, in_queue: true }, steps: [doneSetup] });
  expect((await screen.findByRole("button", { name: "Retry failed (1)" })).hasAttribute("disabled")).toBe(true);
  cleanup();
  open("succeeded", null, [], { run: { ...experiment, state: "done" }, steps: [doneSetup] });
  await screen.findByRole("heading", { name: "Launch: m1" });
  expect(screen.queryByRole("button", { name: /Retry failed/ })).toBeNull();
});

test("the run history lists each attempt: when, from where, how it went and what it ran", async () => {
  open("running", null, [], { run: { ...experiment, state: "running", attempt: 2 }, steps: [doneSetup], attempts: [RESUMED, REFUSED] });
  const history = await screen.findByRole("region", { name: "Run history" });
  const attempts = within(history).getByRole("list", { name: "Attempts" });
  const items = within(attempts).getAllByRole("listitem").filter((item) => item.parentElement === attempts);
  expect(items.map((item) => item.textContent?.match(/^Attempt \d/)?.[0])).toEqual(["Attempt 1", "Attempt 2", "Attempt 3"]);
  expect(items[1]!.textContent).toMatch(/resumed .* from workstation · 1 experiment · submitted/);
  expect(within(items[1]!).getByText("from its checkpoint at iteration 500")).toBeTruthy();
  expect(within(items[1]!).getByText("Asked for walltime 01:00:00")).toBeTruthy();
  expect(items[2]!.textContent).toMatch(/not submitted/);
  expect(within(items[2]!).getByText("submitting it failed: refused")).toBeTruthy();
  expect(within(items[2]!).getByText("from its config")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "3 attempts" }));
  expect(document.activeElement).toBe(history);
  expect(await screen.findByRole("img", { name: "run/seeds/000: running (attempt 2)" })).toBeTruthy();
});

test("a stopped experiment has its own terminal status in the lifecycle", async () => {
  open("succeeded", null, [], { run: { ...experiment, state: "interrupted" } });
  const ring = await screen.findByRole("button", { name: "Go to Experiment Run, Stopped" });
  expect(ring.closest("li")?.getAttribute("data-tone")).toBe("stopped");
  expect(within(screen.getByRole("region", { name: "Experiment Run" })).getByText("Stopped")).toBeTruthy();
});

test("a completed launch can leave setup held and experiments blocked", async () => {
  open("running", null, [], {
    steps: [{ ...setup, state: "held", location: "job", waiting_for: "held", waiting: "native scheduler reason" }],
    run: { ...experiment, state: "not started", blocked_by: setup.name },
  });
  const timeline = within(await screen.findByRole("list", { name: "Mission lifecycle" }));
  expect(timeline.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
    "Go to Launch, Completed", "Go to Setup, Held", "Go to Experiment Run, Blocked",
  ]);
  const steps = within(screen.getByRole("list", { name: "Setup steps" }));
  expect(steps.getByText("Scheduled job")).toBeTruthy();
  expect(steps.getByText("Waiting for release")).toBeTruthy();
  expect(steps.getByText("native scheduler reason")).toBeTruthy();
});

test("setup and preparation have their own summaries and log controls", async () => {
  const prepare = { ...setup, name: "prepare-data", log: "logs/prepare-data/1.out" };
  const bridge = open("launching", null, [], { steps: [setup, prepare] });
  const list = within(await screen.findByRole("list", { name: "Setup steps" }));
  const items = list.getAllByRole("listitem");
  expect(items).toHaveLength(2);
  const environment = within(items[0]!);
  const data = within(items[1]!);
  expect(environment.getByRole("heading", { name: "Environment setup" })).toBeTruthy();
  expect(data.getByRole("heading", { name: "prepare-data" })).toBeTruthy();
  fireEvent.click(environment.getByRole("button", { name: "Show log for setup" }));
  expect(environment.getByRole("heading", { name: "Setup log · setup" })).toBeTruthy();
  await waitFor(() => expect(bridge.asked.some((url) => url.pathname === "/api/v1/missions/m1/experiments/setup/output")).toBe(true));
  fireEvent.click(data.getByRole("button", { name: "Show log for prepare-data" }));
  expect(environment.queryByRole("heading", { name: "Setup log · setup" })).toBeNull();
  expect(data.getByRole("heading", { name: "Setup log · prepare-data" })).toBeTruthy();
  await waitFor(() => expect(bridge.asked.some((url) => url.pathname === "/api/v1/missions/m1/experiments/prepare-data/output")).toBe(true));
});

test("the setup pipeline uses the stage labels, order and states from the Bridge", async () => {
  const unset = { started_at: null, ended_at: null, seconds: null };
  const bridge = open("running", null, [], { stages: { setup: [
    { ...unset, stage: "create_environment", label: "Build environment", state: "done" },
    { ...unset, stage: "check_requirements", label: "Verify packages", state: "running" },
    { ...unset, stage: "mark_ready", label: "Write ready marker", state: "pending" },
  ] } });
  const pipeline = await screen.findByRole("list", { name: "Stages for setup" });
  const items = within(pipeline).getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Build environmentCompleted", "Verify packagesRunning", "Write ready markerPending",
  ]);
  expect(items.map((item) => item.getAttribute("data-tone"))).toEqual(["done", "running", "pending"]);
  expect(bridge.asked.some((url) => url.pathname === "/api/v1/missions/m1" && url.searchParams.get("setup_stages") === "true")).toBe(true);
});

test("a login-node step says what it did with the jobs held for it, naming each one its scheduler refused", async () => {
  open("running", null, [], { releases: { setup: { action: "cancel", at: "2026-12-05T10:00:00Z", jobs: [
    { job_ref: "101", ok: true, said: "" },
    { job_ref: "102", ok: false, said: "Invalid job id specified" },
  ] } } });
  const held = await screen.findByRole("group", { name: "Held jobs of setup" });
  expect(within(held).getByText(/Cancelled 2 held jobs/)).toBeTruthy();
  expect(within(held).getByText("Could not cancel job 102: Invalid job id specified")).toBeTruthy();
  expect(within(held).queryByText(/job 101/)).toBeNull();
});
