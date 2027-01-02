/** The control room rendered at an address, against a fake bridge: what a
 * user sees on each page. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider } from "../api/hooks";
import type { Model } from "../api/models";
import { event, eventStream, fakeBridge, json, liveEventStream, message } from "../api/testing";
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
    observed_at: null,
    state_is_final: false,
    launch_notice: null,
    attempts: [],
    campaign: null,
    launched_file: null,
    file_now: null,
    mission_file_version: null, number: null, version_number: null,
    one_session_file: null, kind: null,
    session_values: null,
    trained_from: [],
    source_missions: [],
    ...overrides,
  };
}

function experiment(name: string, overrides: Partial<Model<"ExperimentState">> = {}): Model<"ExperimentState"> {
  return {
    name,
    values: "lr=0.1",
    variant: null,
    settings: [],
    state: "running",
    detail: "",
    attempt: 1,
    live: true,
    in_queue: true,
    waiting: null,
    config_file: null, blocked_by: null, log: null, waiting_for: null, location: null,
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

/** A file-and-launch graph of one mission running one session, as `/graphs/file-and-launch` serves it. */
function fileAndLaunchGraph() {
  const file = (path: string, kind: string) => ({
    id: `file:${path}`, kind, label: path,
    data: { type: "file", path, kind, problem: null, session_type: null, modified: null, runs_session_types: null, campaign: "vit", shared: false },
  });
  return {
    kinds: ["session", "fragment", "mission", "project", "requirements", "other", "missing", "launch", "missing_launch"],
    relations: ["includes", "runs", "uses_project", "installs", "launched_from", "runs_after", "analyses"],
    nodes: [file("campaigns/vit/missions/sweep.yaml", "mission"), file("campaigns/vit/sessions/small.yaml", "session")],
    edges: [{ source: "file:campaigns/vit/missions/sweep.yaml", target: "file:campaigns/vit/sessions/small.yaml", relation: "runs" }],
    problems: [],
  };
}

test("the address / is Home: the counts, and the files as a graph (a list where it cannot be drawn)", async () => {
  const { router } = renderAt("/", (url) =>
    url.pathname === "/api/v1/graphs/file-and-launch" ? json(fileAndLaunchGraph())
      : url.pathname === "/api/v1/campaigns" ? json([]) : undefined,
  );
  expect(await screen.findByRole("heading", { name: "Home" })).toBeTruthy();
  const counts = await screen.findByLabelText("Counts");
  expect(within(counts).getByRole("link", { name: "1 mission" }).getAttribute("href")).toBe("/missions");
  expect(within(counts).getByRole("link", { name: "0 launches running" }).getAttribute("href")).toBe("/launches?active=true");
  expect(await screen.findByText(/This browser cannot draw the graph/)).toBeTruthy();
  fireEvent.click(screen.getByText("List"));
  const list = await screen.findByRole("table", { name: "Shown" });
  expect(within(list).getByText("campaigns/vit/missions/sweep.yaml")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/");
});

test("the campaigns are at /campaigns", async () => {
  const { router } = renderAt("/campaigns", (url) =>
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
  const { router } = renderAt("/launches", (url) =>
    url.pathname === "/api/v1/missions"
      ? json({
          items: [mission("sweep-1"), mission("sweep-2", { status: "completed" })],
          next_cursor: null,
          warnings: ["one receipt is unreadable"],
          unreachable_hosts: [{ name: "far", reason: "connection refused" }],
        })
      : undefined,
  );
  const table = await screen.findByRole("table", { name: "Launches" });
  expect(within(table).getByRole("link", { name: "sweep-1" }).getAttribute("href")).toBe("/launches/sweep-1");
  expect(within(table).getByText("completed")).toBeTruthy();
  expect(screen.getByText("connection refused", { exact: false })).toBeTruthy();
  expect(screen.getByText("one receipt is unreadable")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/launches");
});

test("the launches page has the hosts asked while it is open, and shows a launch as its host answers", async () => {
  let state = "running";
  const stream = liveEventStream();
  renderAt("/launches", (url) => {
    if (url.pathname === "/api/v1/launch-states/events") return stream.response;
    return url.pathname === "/api/v1/missions"
      ? json({ items: [mission("sweep-1", { state, active: state === "running" })], next_cursor: null, warnings: [], unreachable_hosts: [] }) : undefined;
  });
  const table = await screen.findByRole("table", { name: "Launches" });
  expect(await within(table).findByText("running")).toBeTruthy();
  state = "interrupted";
  stream.send(message("events", "c1", { events: [event("launch.states_observed", 1, { host: "cluster", missions: ["sweep-1"], problem: null })], reset: false }));
  expect(await within(table).findByText("interrupted")).toBeTruthy();
});

test("a launch's page goes on asking while a run that stopped may still be seen to have ended otherwise", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const states = ["ended without a record", "interrupted"];
    let final = false;
    const { asked } = renderAt("/launches/sweep-1", (url) => url.pathname === "/api/v1/missions/sweep-1"
      ? json({ mission: mission("sweep-1", { state_is_final: final }), host: { transport: "ssh", name: "cluster" }, problem: null, warnings: [],
        experiments: [experiment("probes/frozen/001", { state: states[final ? 1 : 0]!, live: false, in_queue: false })], steps: [] }) : undefined);
    const times = () => asked.filter((url) => url.pathname === "/api/v1/missions/sweep-1").length;
    await waitFor(() => expect(times()).toBe(1));
    await vi.advanceTimersByTimeAsync(1_000);
    final = true;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(times()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(times()).toBe(2); // final: not asked again
  } finally {
    vi.useRealTimers();
  }
});

test("the top bar names the project by its repository's folder, as the browser tab's title does, and which naavik", async () => {
  renderAt("/campaigns", () => undefined);
  const banner = await screen.findByRole("banner");
  const name = await within(banner).findByRole("link", { name: "repo" });
  expect(name.getAttribute("href")).toBe("/");
  expect(within(banner).getByText("naavik 0.9").getAttribute("title")).toBe("/work/repo");
  await waitFor(() => expect(document.title).toBe("repo · naavik"));
});

test("a filter goes into the address and the listing asks for it", async () => {
  const { router, asked } = renderAt("/launches", (url) =>
    url.pathname === "/api/v1/missions" ? json({ items: [], next_cursor: null, warnings: [], unreachable_hosts: [] }) : undefined,
  );
  fireEvent.click(await screen.findByLabelText("Only active"));
  await waitFor(() => expect(router.state.location.search).toEqual({ active: true }));
  await waitFor(() =>
    expect(asked.some((url) => url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true")).toBe(true),
  );
  expect(await screen.findByText("no launch matches")).toBeTruthy();
});

test("a listing of more than a page asks for the next by its cursor", async () => {
  renderAt("/launches", (url) => {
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
  renderAt("/launches/sweep-1", (url) => {
    if (url.pathname === "/api/v1/missions/sweep-1") {
      return json({
        mission: mission("sweep-1", { attempts: [{ attempt: 2, kind: "resume", created: null, submitted_from: null, status: "submitted",
          error: null, tasks: {}, resources: {}, overrides: [] }] }),
        host: { transport: "ssh", name: "cluster" },
        problem: null,
        warnings: [],
        experiments: [experiment("probes/frozen/001"), experiment("probes/frozen/002", { state: "failed", in_queue: false })],
        steps: [experiment("setup/env", { state: "completed", in_queue: false })],
      });
    }
    if (url.pathname === "/api/v1/missions/sweep-1/events") {
      if (!url.searchParams.get("types")?.includes("mission.submitted")) return eventStream();
      return eventStream(
        message("events", "c1", { events: [event("mission.submitted", 1, { experiments: ["a", "b"], jobs: { j: "7" } })], reset: false }),
      );
    }
    return undefined;
  });
  // Each run of its tree links to its experiment's page.
  expect((await screen.findByRole("link", { name: "Open experiment probes/frozen/001" })).getAttribute("href")).toBe(
    "/launches/sweep-1/experiments/probes/frozen/001",
  );
  expect(within(screen.getByRole("list", { name: "Setup steps" })).getByRole("heading", { name: "setup/env" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Events" })).toBeTruthy();
  const launch = within(screen.getByRole("region", { name: "Launch" }));
  fireEvent.click(await launch.findByRole("button", { name: "Show launch log" }));
  expect(launch.getByText("Submitted 2 experiments as 1 job")).toBeTruthy();
});

test("a mission the bridge has no receipt for says so", async () => {
  renderAt("/launches/nowhere", () => undefined);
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
  renderAt("/launches/sweep-1/experiments/probes/frozen/001", (url) =>
    url.pathname === "/api/v1/missions/sweep-1/experiments/probes/frozen/001"
      ? json(DETAIL)
      : url.pathname.endsWith("/events")
        ? json({ code: "not_found", message: "probes/frozen/001 has not started a session on cluster yet", problems: [] }, 404)
        : undefined,
  );
  expect(await screen.findByText("Waiting for the session to start")).toBeTruthy();
  expect(screen.getByText(/has not started a session on cluster yet\. Retrying every 10 s\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }));
  expect(await screen.findByText("No run log yet.")).toBeTruthy();
});

test("an experiment that ended before its session started explains why and links to setup", async () => {
  const experimentState = experiment("probes/frozen/001", {
    state: "not started",
    in_queue: false,
    detail: "setup failed (conda create exited 1); see: naavik logs sweep-1 setup",
    blocked_by: "setup",
  });
  const asked: string[] = [];
  renderAt("/launches/sweep-1/experiments/probes/frozen/001", (url) => {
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
  expect(await screen.findByText("Ended before the session started")).toBeTruthy();
  expect(screen.getByText(/^not started: setup failed \(conda create exited 1\)/)).toBeTruthy();
  expect(screen.queryByText("Waiting for the session to start")).toBeNull();
  expect(screen.getByRole("tab", { name: "Logs", selected: true })).toBeTruthy();
  expect(screen.getByRole("link", { name: "View setup log" }).getAttribute("href")).toBe("/launches/sweep-1?setup=setup");
  expect(asked.some((path) => path.endsWith("/output"))).toBe(false);
});


/** What `naavik.presentation` answers for an experiment that recorded the scalars `tags`: its
 * quantities, and each one's curves (one value at iteration 1). */
function presented(url: URL, tags: string[]): Response | undefined {
  if (url.pathname === "/api/v1/presentation/experiment/quantities") {
    return json(tags.map((name) => ({
      name, kind: "scalar", sessions: 1, recordings: 1, first_iteration: 1, last_iteration: 1, shape: null, dtype: null,
      columns: null, view: null, views: ["line"],
    })));
  }
  if (url.pathname === "/api/v1/presentation/experiment/curves") {
    return json(url.searchParams.getAll("quantity").map((quantity) => ({
      reset: true, lines: [], bands: [], notes: [], cursor: `${quantity}-1`,
      curves: {
        quantity, bucket_width: 1, first_iteration: null, last_iteration: null, bands: [], notes: [], cursor: `${quantity}-1`,
        lines: [{ session_id: "probes/frozen/001", group: null, values: 1, nonfinite: 0, removed: [], buckets: [{
          start: 1, count: 1, nonfinite: 0, mean: 1, low: 1, low_iteration: 1, high: 1, high_iteration: 1,
          first_value: 1, first_value_iteration: 1, last_value: 1, last_value_iteration: 1 }] }],
      },
    })));
  }
  return undefined;
}

test("what several hooks record at an iteration is one row of the metrics table and in every chart", async () => {
  const base = "/api/v1/missions/sweep-1/experiments/probes/frozen/001";
  renderAt("/launches/sweep-1/experiments/probes/frozen/001", (url) => {
    if (url.pathname === base) return json({ ...DETAIL, experiment: experiment("probes/frozen/001") });
    if (url.pathname === `${base}/events`) {
      return eventStream(message("events", "c1", {
        events: [
          event("session.metrics", 10, { iteration: 1, values: { "validation/kl": 2.07 } }),
          event("session.metrics", 11, { iteration: 1, values: { "dct/kl": 1.58 } }),
          event("session.metrics", 13, { iteration: 1, loss: 11.59, grad_norm: 14.5, lrs: [4e-7], values: {} }),
          event("session.metrics", 95, { iteration: 500, values: { "dct/kl": 1.34 } }),
          event("session.metrics", 97, { iteration: 500, loss: 10.32, grad_norm: 2.43, lrs: [1e-4], values: {} }),
        ],
        reset: false,
      }));
    }
    const recorded = presented(url, ["dct/kl", "optimizer/completed_steps", "optimizer/grad_norm", "optimizer/last_loss", "optimizer/lr/group_0", "validation/kl"]);
    if (recorded) return recorded;
    return url.pathname.endsWith("/output") ? json({ code: "not_found", message: "not there", problems: [] }, 404) : undefined;
  });
  for (const name of ["Loss", "Grad norm", "Learning rate", "validation/kl", "dct/kl"]) {
    expect(await screen.findByRole("figure", { name: `${name} over iterations` })).toBeTruthy();
  }
  expect(screen.getByRole("tab", { name: "Metrics (2)" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Table" }));
  const rows = within(await screen.findByRole("table", { name: "Metrics" })).getAllByRole("row").slice(1);
  // Newest first: each iteration once, with what every hook recorded there.
  expect(rows.map((item) => within(item).getAllByRole("cell").map((cell) => cell.textContent))).toEqual([
    ["500", "10.32", "2.43", "0.0001", "", "1.34"],
    ["1", "11.59", "14.5", "4e-7", "2.07", "1.58"],
  ]);
});

test("an experiment's session events show its progress, metrics and output", async () => {
  const detail = {
    ...DETAIL,
    experiment: experiment("probes/frozen/001"),
    attempts: [{ attempt: 1, job_ref: "77", log: "logs/1.out" }],
    checkpoints: [{ path: "ckpt/10", iteration: 10, total_iterations: 100 }],
  };
  const { asked } = renderAt("/launches/sweep-1/experiments/probes/frozen/001", (url) => {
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
    return presented(url, ["acc", "optimizer/last_loss"]);
  });
  expect(await screen.findByText("iteration 12 of 100")).toBeTruthy();
  expect(screen.getByText("· training")).toBeTruthy();
  // The live figures; the metrics tab (shown first) draws one chart per recorded metric.
  expect(screen.getByText("0.25")).toBeTruthy();
  expect(await screen.findByRole("figure", { name: "Loss over iterations" })).toBeTruthy();
  expect(screen.getByRole("figure", { name: "acc over iterations" })).toBeTruthy();
  expect(screen.queryByRole("figure", { name: "Grad norm over iterations" })).toBeNull();
  expect(screen.getByRole("progressbar", { name: "progress" })).toBeTruthy();
  // Its output is in the page, in its Logs tab; there is no Logs window.
  expect(screen.queryByRole("button", { name: "Logs" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }));
  await waitFor(() => expect(asked.some((url) => url.pathname.endsWith("/output"))).toBe(true));
  const output = asked.find((url) => url.pathname.endsWith("/output"))!;
  expect([output.searchParams.get("attempt"), output.searchParams.get("tail")]).toEqual(["1", String(256 * 1024)]);
  expect(await screen.findByRole("region", { name: "Run output" })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: /Metrics/ }));
  fireEvent.click(await screen.findByRole("radio", { name: "Table" }));
  const metrics = await screen.findByRole("table", { name: "Metrics" });
  expect(within(metrics).getByText("acc")).toBeTruthy();
  expect(within(metrics).getByText("0.25")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: /Checkpoints and attempts/ }));
  expect(within(await screen.findByRole("table", { name: "Checkpoints" })).getByText("ckpt/10")).toBeTruthy();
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
  renderAt("/launches/sweep-1/experiments/probes/frozen/001", (url) =>
    url.pathname === "/api/v1/missions/sweep-1/experiments/probes/frozen/001" ? json(DETAIL) : undefined,
  );
  fireEvent.click(await screen.findByRole("button", { name: "View config" }));
  const text = await screen.findByText((_, element) => element?.tagName === "PRE" && element.textContent === DETAIL.config_text);
  expect(text).toBeTruthy();
  expect(screen.getByText("tasks/probes/frozen/001/config.yaml")).toBeTruthy();
});

test("without the file's text, the config is shown as its parsed value", async () => {
  renderAt("/launches/sweep-1/experiments/probes/frozen/001", (url) =>
    url.pathname === "/api/v1/missions/sweep-1/experiments/probes/frozen/001" ? json({ ...DETAIL, config_text: null }) : undefined,
  );
  fireEvent.click(await screen.findByRole("button", { name: "View config" }));
  expect(await screen.findByText((_, element) => element?.tagName === "PRE" && element.textContent === '{\n  "lr": 0.1\n}')).toBeTruthy();
});

test("the missions in progress are listed again above all of them, unless only the active ones are asked for", async () => {
  const { asked } = renderAt("/launches", (url) =>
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
  const all = screen.getByRole("table", { name: "Launches" });
  expect(within(all).getByRole("link", { name: "sweep-1" })).toBeTruthy();

  fireEvent.click(screen.getByLabelText("Only active"));
  await waitFor(() => expect(screen.queryByRole("table", { name: "In progress" })).toBeNull());
  expect(asked.some((url) => url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true")).toBe(true);
});

test("there is no page of every run record", async () => {
  renderAt("/runs", () => undefined);
  expect(await screen.findByRole("heading", { name: "No such page" })).toBeTruthy();
});

test("a launch's address from before launches had their own is the launch's", async () => {
  const { router } = renderAt("/missions/sweep-1/experiments/probes/frozen/001?tab=metrics", () => undefined);
  await waitFor(() => expect(router.state.location.pathname).toBe("/launches/sweep-1/experiments/probes/frozen/001"));
  expect(router.state.location.search).toEqual({ tab: "metrics" });
});

test("a filtered address of the missions list, which listed launches before, lists the launches", async () => {
  const { router } = renderAt("/missions?live=1", () => undefined);
  await waitFor(() => expect(router.state.location.pathname).toBe("/launches"));
  expect(router.state.location.search).toEqual({ live: true });
});

test.each([
  ["/mission-files", "/missions", {}],
  ["/mission-files/new?from=campaigns%2Fc%2Fsessions%2Fs.yaml", "/missions/new", { from: "campaigns/c/sessions/s.yaml" }],
  ["/mission-files/campaigns/c/missions/m.yaml", "/missions/campaigns/c/missions/m.yaml", {}],
])("the mission files' earlier address %s is %s", async (from, to, search) => {
  const { router } = renderAt(from, (url) => (url.pathname === "/api/v1/mission-files" ? json({ items: [], generated_mission_files: [] }) : undefined));
  await waitFor(() => expect(router.state.location.pathname).toBe(to));
  expect(router.state.location.search).toEqual(search);
});

test.each([
  ["campaigns/c/missions/m.yaml", "of mission"],
  // A session file launched by itself: its generated mission file.
  ["campaigns/c/sessions/s.yaml", "of mission"],
  ["campaigns/c/missions/gone.yaml", "launched from"],
])("a launch says the mission it is of (%s)", async (file, words) => {
  renderAt("/launches/sweep-1", (url) => {
    if (url.pathname === "/api/v1/missions/sweep-1") {
      return json({
        mission: mission("sweep-1", { launched_file: file }), host: { transport: "ssh", name: "cluster" },
        problem: null, warnings: [], experiments: [], steps: [],
      });
    }
    if (url.pathname === "/api/v1/mission-files") {
      return json({ items: ["campaigns/c/missions/m.yaml"], generated_mission_files: ["campaigns/c/sessions/s.yaml"] });
    }
    if (url.pathname === "/api/v1/missions/sweep-1/events") return eventStream();
    return undefined;
  });
  expect(await screen.findByRole("heading", { name: "Launch: sweep-1" })).toBeTruthy();
  const line = await screen.findByText(words, { exact: false });
  const link = within(line).queryByRole("link", { name: file });
  // To its mission's overview, this launch lit.
  const overview = `/missions/${file}?tab=overview&launch=sweep-1`;
  expect(link?.getAttribute("href") ?? null).toBe(words === "of mission" ? overview : null);
  // A generated one says so.
  expect(screen.queryByText("generated") !== null).toBe(file.includes("/sessions/"));
  // Back to its mission page, or to every launch when its file is gone.
  const back = await screen.findByRole("link", { name: /^Back to / });
  await waitFor(() => expect(back.getAttribute("href")).toBe(words === "of mission" ? overview : "/launches"));
});

test("a picture a run recorded is among the charts of its group, after them, with its own pin and its iterations to slide along", async () => {
  localStorage.clear();
  const base = "/api/v1/missions/sweep-1/experiments/probes/frozen/001";
  const picture = (seq: number, iteration: number) => event("session.data_saved", seq, {
    name: "dct/kl", iteration, kind: "picture", path: `data/dct/kl/${iteration}.png`, shape: [6, 8], dtype: null, columns: null, view: null });
  renderAt("/launches/sweep-1/experiments/probes/frozen/001", (url) => {
    if (url.pathname === base) return json({ ...DETAIL, experiment: experiment("probes/frozen/001") });
    if (url.pathname === `${base}/events`) return eventStream(message("events", "c", { events: [picture(1, 100), picture(2, 200)], reset: false }), message("end", "c", {}));
    if (url.pathname === "/api/v1/presentation/experiment/value") {
      return json({ quantity: "dct/kl", kind: "picture", iteration: Number(url.searchParams.get("iteration")), iterations: [100, 200], shape: [6, 8],
        dtype: null, columns: null, view: "picture", views: ["picture"], at: [], lines: [], cells: null, histogram: null, image: null, table: null,
        scatter: null, picture: { width: 8, height: 6, png: "" }, notes: [] });
    }
    return presented(url, ["acc", "dct/kl"]);                                  // a scalar of the same name too
  });
  const group = await screen.findByRole("region", { name: "Charts: dct" });
  expect(await within(group).findByRole("figure", { name: "dct/kl" })).toBeTruthy();
  await within(group).findByRole("figure", { name: "dct/kl over iterations" });
  expect(within(group).getAllByRole("figure").map((figure) => figure.getAttribute("aria-label"))).toEqual(["dct/kl over iterations", "dct/kl"]);
  fireEvent.keyDown(within(group).getByRole("slider", { name: "Iteration of dct/kl" }), { key: "ArrowLeft" });
  expect(within(group).getByText("Iteration 100 · 1 of 2")).toBeTruthy();

  fireEvent.click(within(group).getByRole("button", { name: "Pin picture dct/kl" }));
  const pinned = screen.getByRole("region", { name: "Charts: Pinned" });
  expect(await within(pinned).findByRole("figure", { name: "dct/kl" })).toBeTruthy();
  expect(within(pinned).queryByRole("figure", { name: "dct/kl over iterations" })).toBeNull();       // the chart is not pinned
  localStorage.clear();
});

test("a run's charts are in groups by their tag, the optimizer's first and Other last; a pinned one comes first, on every run", async () => {
  localStorage.clear();
  const base = "/api/v1/missions/sweep-1/experiments/probes/frozen/001";
  const page = () => renderAt("/launches/sweep-1/experiments/probes/frozen/001", (url) => {
    if (url.pathname === base) return json({ ...DETAIL, experiment: experiment("probes/frozen/001") });
    if (url.pathname.endsWith("/events")) return eventStream();
    const recorded = presented(url, ["acc", "dct/predicted_entropy", "dct/kl", "optimizer/last_loss", "validation/kl", "a/b/c"]);
    if (recorded) return recorded;
    return url.pathname.endsWith("/output") ? json({ code: "not_found", message: "not there", problems: [] }, 404) : undefined;
  });
  const groups = () => screen.getAllByRole("region", { name: /^Charts: / }).map((region) => region.getAttribute("aria-label"));
  const figuresIn = (group: string) => within(screen.getByRole("region", { name: `Charts: ${group}` }))
    .getAllByRole("figure").map((figure) => figure.getAttribute("aria-label")).filter((name) => name!.endsWith(" over iterations"));
  page();
  await screen.findByRole("figure", { name: "dct/kl over iterations" });
  expect(groups()).toEqual(["Charts: optimizer", "Charts: a/b", "Charts: dct", "Charts: validation", "Charts: Other"]);
  expect(figuresIn("dct")).toEqual(["dct/predicted_entropy over iterations", "dct/kl over iterations"]);
  // In its group a chart is named by the rest of its tag; its figure by the whole.
  expect(within(screen.getByRole("region", { name: "Charts: a/b" })).getByRole("heading", { name: "c" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Pin chart dct/kl" }));
  expect(groups()[0]).toBe("Charts: Pinned");
  expect(figuresIn("Pinned")).toEqual(["dct/kl over iterations"]);
  expect(figuresIn("dct")).toEqual(["dct/predicted_entropy over iterations"]);              // drawn once: out of its group
  expect(within(screen.getByRole("region", { name: "Charts: Pinned" })).getByRole("heading", { name: "dct/kl" })).toBeTruthy();

  cleanup();                                                                               // another visit: still pinned
  page();
  await screen.findByRole("figure", { name: "dct/kl over iterations" });
  expect(figuresIn("Pinned")).toEqual(["dct/kl over iterations"]);
  fireEvent.click(screen.getByRole("button", { name: "Unpin chart dct/kl" }));
  expect(groups()[0]).toBe("Charts: optimizer");

  // A group folds: none of its charts drawn.
  const dct = screen.getByRole("region", { name: "Charts: dct" });
  fireEvent.click(within(dct).getByRole("button", { expanded: true }));
  expect(within(dct).queryAllByRole("figure")).toEqual([]);
  localStorage.clear();
});
