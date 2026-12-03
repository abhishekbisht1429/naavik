/** The control room rendered at an address, against a fake bridge: what a
 * user sees on each page. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider } from "../api/hooks";
import type { Model } from "../api/models";
import { event, eventStream, fakeBridge, json, message } from "../api/testing";
import { routeTree } from "./router";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

function mission(id: string, overrides: Partial<Model<"Mission">> = {}): Model<"Mission"> {
  return {
    mission: id,
    created: "2026-11-27T10:00:00Z",
    host: { transport: "ssh", name: "cluster" },
    launched_with_host: null,
    batch_dir: `/scratch/${id}`,
    description: "a sweep",
    experiment_count: 2,
    status: "running",
    error: null,
    origin: "local",
    submitted_from: null,
    state: null,
    active: null,
    experiment_states: null,
    now: null,
    problem: null,
    attempts: [],
    campaign: null,
    ...overrides,
  };
}

function experiment(name: string, overrides: Partial<Model<"ExperimentState">> = {}): Model<"ExperimentState"> {
  return {
    name,
    values: "lr=0.1",
    variant: null,
    state: "running",
    detail: "",
    attempt: 1,
    live: true,
    in_queue: true,
    waiting: null,
    config_file: null, blocked_by: null,
    ...overrides,
  };
}

function renderAt(path: string, answer: (url: URL) => Response | undefined) {
  const bridge = fakeBridge((url) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url)));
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

test("the address / is the campaigns", async () => {
  const { router } = renderAt("/", (url) =>
    url.pathname === "/api/v1/campaigns"
      ? json([{ name: "vit", description: "how ViTs scale", folder: "campaigns/vit", problem: null,
          sessions: ["campaigns/vit/sessions/small.yaml"], missions: [], shared_components: [] }])
      : url.pathname === "/api/v1/outside-campaigns"
        ? json({ shared_components: [], in_no_campaign: [] })
        : url.pathname === "/api/v1/config-graph"
          ? json({ files: [], references: [], problems: [] })
          : undefined,
  );
  const card = await screen.findByLabelText("Campaign vit");
  expect(within(card).getByRole("link", { name: "vit" }).getAttribute("href")).toBe("/campaigns/vit");
  expect(within(card).getByText("1 sessions")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/campaigns");
});

test("the missions list says what could not be read above it", async () => {
  const { router } = renderAt("/missions", (url) =>
    url.pathname === "/api/v1/missions"
      ? json({
          items: [mission("sweep-1"), mission("sweep-2", { status: "completed" })],
          next_cursor: null,
          warnings: ["one receipt is unreadable"],
          unreachable_hosts: [{ name: "far", reason: "connection refused" }],
        })
      : undefined,
  );
  const table = await screen.findByRole("table", { name: "Missions" });
  expect(within(table).getByRole("link", { name: "sweep-1" }).getAttribute("href")).toBe("/missions/sweep-1");
  expect(within(table).getByText("completed")).toBeTruthy();
  expect(screen.getByText("connection refused", { exact: false })).toBeTruthy();
  expect(screen.getByText("one receipt is unreadable")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/missions");
  expect(await screen.findByText("/work/repo · naavik 0.9")).toBeTruthy();
});

test("a filter goes into the address and the listing asks for it", async () => {
  const { router, asked } = renderAt("/missions", (url) =>
    url.pathname === "/api/v1/missions" ? json({ items: [], next_cursor: null, warnings: [], unreachable_hosts: [] }) : undefined,
  );
  fireEvent.click(await screen.findByLabelText("Only active"));
  await waitFor(() => expect(router.state.location.search).toEqual({ active: true }));
  await waitFor(() =>
    expect(asked.some((url) => url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true")).toBe(true),
  );
  expect(await screen.findByText("no mission matches")).toBeTruthy();
});

test("a listing of more than a page asks for the next by its cursor", async () => {
  renderAt("/missions", (url) => {
    if (url.pathname !== "/api/v1/missions") return undefined;
    return url.searchParams.get("cursor") === "next"
      ? json({ items: [mission("sweep-3")], next_cursor: null, warnings: [], unreachable_hosts: [] })
      : json({ items: [mission("sweep-1")], next_cursor: "next", warnings: [], unreachable_hosts: [] });
  });
  fireEvent.click(await screen.findByRole("button", { name: "More" }));
  expect(await screen.findByRole("link", { name: "sweep-3" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "More" })).toBeNull();
});

test("a mission shows its experiments, linked, and its own events", async () => {
  renderAt("/missions/sweep-1", (url) => {
    if (url.pathname === "/api/v1/missions/sweep-1") {
      return json({
        mission: mission("sweep-1", { attempts: [{}] as never }),
        host: { transport: "ssh", name: "cluster" },
        problem: null,
        warnings: [],
        experiments: [experiment("probes/frozen/001"), experiment("probes/frozen/002", { state: "failed", in_queue: false })],
        steps: [experiment("setup/env", { state: "completed", in_queue: false })],
      });
    }
    if (url.pathname === "/api/v1/missions/sweep-1/events") {
      expect(url.searchParams.get("types")).toBe("mission.*");
      return eventStream(
        message("events", "c1", { events: [event("mission.submitted", 1, { experiments: ["a", "b"], jobs: { j: "7" } })], reset: false }),
      );
    }
    return undefined;
  });
  const experiments = await screen.findByRole("table", { name: "Experiments" });
  expect(within(experiments).getByRole("link", { name: "probes/frozen/001" }).getAttribute("href")).toBe(
    "/missions/sweep-1/experiments/probes/frozen/001",
  );
  expect(within(screen.getByRole("table", { name: "Setup steps" })).getByText("setup/env")).toBeTruthy();
  expect(await screen.findByText("Submitted 2 experiments as 1 job")).toBeTruthy();
});

test("a mission the bridge has no receipt for says so", async () => {
  renderAt("/missions/nowhere", () => undefined);
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("no /api/v1/missions/nowhere")).toBeTruthy();
});

const DETAIL = {
  host: { transport: "ssh", name: "cluster" },
  experiment: experiment("probes/frozen/001", { state: "pending", in_queue: true }),
  record: null,
  config: { lr: 0.1 },
  config_text: "# the learning rate\nlr: 0.1\n",
  attempts: [],
  checkpoints: [],
  steps: [],
  warnings: [],
};

test("an experiment whose session has not started waits for it", async () => {
  renderAt("/missions/sweep-1/experiments/probes/frozen/001", (url) =>
    url.pathname === "/api/v1/missions/sweep-1/experiments/probes/frozen/001"
      ? json(DETAIL)
      : url.pathname.endsWith("/events")
        ? json({ code: "not_found", message: "probes/frozen/001 has not started a session on cluster yet", problems: [] }, 404)
        : undefined,
  );
  expect(await screen.findByText("Waiting for its session to start")).toBeTruthy();
  expect(screen.getByText(/has not started a session on cluster yet\. Asked again every 10 s\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }));
  expect(await screen.findByText("not submitted yet: no output")).toBeTruthy();
});

test("an experiment that ended before its session started says so, with the log of the step it waited for", async () => {
  const experimentState = experiment("probes/frozen/001", {
    state: "not started",
    in_queue: false,
    detail: "setup failed (conda create exited 1); see: naavik logs sweep-1 setup",
    blocked_by: "setup",
  });
  const asked: string[] = [];
  renderAt("/missions/sweep-1/experiments/probes/frozen/001", (url) => {
    asked.push(url.pathname);
    if (url.pathname === "/api/v1/missions/sweep-1/experiments/probes/frozen/001") return json({
        ...DETAIL,
        experiment: experimentState,
        steps: [{ step: experiment("setup", { state: "failed", in_queue: false, attempt: null }), record: null, log: "logs/setup/7.out" }],
      });
    return url.pathname.endsWith("/events") || url.pathname.endsWith("/output")
      ? json({ code: "not_found", message: "not there", problems: [] }, 404)
      : undefined;
  });
  expect(await screen.findByText("It ended before its session started")).toBeTruthy();
  expect(screen.getByText(/^not started: setup failed \(conda create exited 1\)/)).toBeTruthy();
  expect(screen.queryByText("Waiting for its session to start")).toBeNull();
  // It opens on the log that says why.
  expect(screen.getByRole("tab", { name: "Logs", selected: true })).toBeTruthy();
  await waitFor(() => expect(asked.some((path) => path.endsWith("/experiments/setup/output"))).toBe(true));
});

test("an experiment's session events show its progress, metrics and output", async () => {
  const detail = {
    ...DETAIL,
    experiment: experiment("probes/frozen/001"),
    attempts: [{ attempt: 1, job_ref: "77", log: "logs/1.out" }],
    checkpoints: [{ path: "ckpt/10", iteration: 10, total_iterations: 100 }],
  };
  const { asked } = renderAt("/missions/sweep-1/experiments/probes/frozen/001", (url) => {
    const base = "/api/v1/missions/sweep-1/experiments/probes/frozen/001";
    if (url.pathname === base) return json(detail);
    if (url.pathname === `${base}/events`) {
      return eventStream(
        message("events", "c1", {
          events: [
            event("session.metrics", 1, { iteration: 10, max_iterations: 100, loss: 0.25, values: { acc: 0.9 } }),
            event("session.progress", 2, { iteration: 12, per_second: 4, stage: "training" }),
          ],
          reset: false,
        }),
      );
    }
    if (url.pathname === `${base}/output`) {
      return eventStream(message("events", "o1", { events: [event("output.text", 5, { text: "step 1\\n" })], reset: false }));
    }
    return undefined;
  });
  expect(await screen.findByText("iteration 12 of 100")).toBeTruthy();
  expect(screen.getByText("· training")).toBeTruthy();
  // The live figures, and the same loss in the metrics table (the tab shown first).
  expect(screen.getAllByText("0.25")).toHaveLength(2);
  expect(screen.getByRole("progressbar", { name: "progress" })).toBeTruthy();
  // Its output is in the page, in its Logs tab; there is no Logs window.
  expect(screen.queryByRole("button", { name: "Logs" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }));
  await waitFor(() => expect(asked.some((url) => url.pathname.endsWith("/output"))).toBe(true));
  const output = asked.find((url) => url.pathname.endsWith("/output"))!;
  expect([output.searchParams.get("attempt"), output.searchParams.get("tail")]).toEqual(["1", String(256 * 1024)]);
  expect(await screen.findByTestId("terminal")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: /Metrics/ }));
  const metrics = await screen.findByRole("table", { name: "Metrics" });
  expect(within(metrics).getByText("acc")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: /Checkpoints and attempts/ }));
  expect(within(await screen.findByRole("table", { name: "Checkpoints" })).getByText("ckpt/10")).toBeTruthy();
});

function run(id: string, state = "finished"): Model<"RunSummary"> {
  return { run_id: id, started: "2026-11-27T09:00:00Z", host: "node-1", state, code: null, launch: {} };
}

/** The runs a listing answers: those in `?state=`, as the bridge filters them. */
function byState<T extends { state: string }>(url: URL, runs: T[]): T[] {
  const state = url.searchParams.get("state");
  return state ? runs.filter((item) => item.state === state) : runs;
}

test("the runs going now are listed again above all of them", async () => {
  renderAt("/runs", (url) =>
    url.pathname === "/api/v1/runs"
      ? json({ items: byState(url, [run("r1", "running"), run("r2")]), next_cursor: null, registry: "/r", problems: [] })
      : undefined,
  );
  const going = await screen.findByRole("table", { name: "In progress" });
  expect(within(going).getByText("r1")).toBeTruthy();
  expect(within(going).queryByText("r2")).toBeNull();
  expect(within(screen.getByRole("table", { name: "Runs" })).getByText("r2")).toBeTruthy();
});

test("two runs picked on the runs page are compared", async () => {
  const { router } = renderAt("/runs", (url) => {
    if (url.pathname === "/api/v1/runs") {
      return json({ items: byState(url, [run("r1"), run("r2"), run("r3", "failed")]), next_cursor: null, registry: "/runs", problems: [] });
    }
    if (url.pathname === "/api/v1/runs/r2/diff/r3") {
      return json({
        left: "r2",
        right: "r3",
        code: null,
        config: [{ key: "optimizer.lr", left: 0.1, right: null, in_left: true, in_right: false }],
        environment: [],
        ranks: [],
        not_compared: ["seed"],
      });
    }
    return undefined;
  });
  await screen.findByLabelText("compare r1");
  const compare = screen.getByRole("link", { name: "Compare" });
  for (const id of ["r1", "r2", "r3"]) fireEvent.click(screen.getByLabelText(`compare ${id}`));
  await waitFor(() => expect(compare.getAttribute("href")).toBe("/runs/r2/diff/r3"));
  fireEvent.click(compare);
  const config = await screen.findByRole("table", { name: "Config" });
  expect(within(config).getByText("(absent)")).toBeTruthy();
  expect(screen.getByText("the same commit")).toBeTruthy();
  expect(screen.getByText("not compared: seed")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/runs/r2/diff/r3");
});

test("a bridge refusal shows its located problems", async () => {
  renderAt("/runs/r9", (url) =>
    url.pathname === "/api/v1/runs/r9"
      ? json(
          {
            code: "invalid",
            message: "the run's record is not valid",
            problems: [{ message: "not a number", kind: "invalid_value", location: { file: "record.json", path: ["metrics", 0] } }],
          },
          422,
        )
      : undefined,
  );
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("the run's record is not valid")).toBeTruthy();
  expect(within(alert).getByText("record.json metrics[0]")).toBeTruthy();
  expect(within(alert).getByText("not a number")).toBeTruthy();
});

test("an address that is no page says what there is", async () => {
  renderAt("/nowhere", () => undefined);
  expect(await screen.findByText("No such page")).toBeTruthy();
});

test("an experiment's config is its file as written on its host", async () => {
  renderAt("/missions/sweep-1/experiments/probes/frozen/001", (url) =>
    url.pathname === "/api/v1/missions/sweep-1/experiments/probes/frozen/001" ? json(DETAIL) : undefined,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Config" }));
  const text = await screen.findByText((_, element) => element?.tagName === "PRE" && element.textContent === DETAIL.config_text);
  expect(text).toBeTruthy();
  expect(screen.getByText("tasks/probes/frozen/001/config.yaml")).toBeTruthy();
});

test("without the file's text, the config is shown as its parsed value", async () => {
  renderAt("/missions/sweep-1/experiments/probes/frozen/001", (url) =>
    url.pathname === "/api/v1/missions/sweep-1/experiments/probes/frozen/001" ? json({ ...DETAIL, config_text: null }) : undefined,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Config" }));
  expect(await screen.findByText((_, element) => element?.tagName === "PRE" && element.textContent === '{\n  "lr": 0.1\n}')).toBeTruthy();
});

test("runs picked are compared session by session", async () => {
  const { router } = renderAt("/runs", (url) =>
    url.pathname === "/api/v1/runs" ? json({ items: byState(url, [run("r1"), run("r2")]), next_cursor: null, registry: "/r", problems: [] }) : undefined,
  );
  const link = await screen.findByRole("link", { name: "Compare sessions" });
  expect(link.getAttribute("data-disabled") ?? link.getAttribute("aria-disabled")).toBeTruthy();
  fireEvent.click(await screen.findByLabelText("compare r2"));
  fireEvent.click(screen.getByRole("link", { name: "Compare sessions" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/comparisons"));
  expect(router.state.location.search).toMatchObject({ run: ["r2"] });
});

test("the missions in progress are listed again above all of them, unless only the active ones are asked for", async () => {
  const { asked } = renderAt("/missions", (url) =>
    url.pathname === "/api/v1/missions"
      ? json({
          items: url.searchParams.get("active") === "true"
            ? [mission("sweep-2", { status: "running" })]
            : [mission("sweep-1", { status: "completed" }), mission("sweep-2", { status: "running" })],
          next_cursor: null,
          warnings: [],
          unreachable_hosts: [],
        })
      : undefined,
  );
  const running = await screen.findByRole("table", { name: "In progress" });
  expect(within(running).getByRole("link", { name: "sweep-2" })).toBeTruthy();
  expect(within(running).queryByRole("link", { name: "sweep-1" })).toBeNull();
  const all = screen.getByRole("table", { name: "Missions" });
  expect(within(all).getByRole("link", { name: "sweep-1" })).toBeTruthy();

  fireEvent.click(screen.getByLabelText("Only active"));
  await waitFor(() => expect(screen.queryByRole("table", { name: "In progress" })).toBeNull());
  expect(asked.some((url) => url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true")).toBe(true);
});
