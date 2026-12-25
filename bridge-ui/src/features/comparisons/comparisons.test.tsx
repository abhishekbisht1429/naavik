import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";

type Asked = Sent & { url: URL };
import { routeTree } from "../../app/router";
import { overviewLink } from "./overview/overviewAddress";
import { launchOf } from "./overview/overviewPageTesting";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

function record(dir: string): Model<"SessionRecordView"> {
  return {
    session_dir: dir, task: null, variant: {}, extensions: 0, writers: ["tb"], attempts: [], rewritten: {},
    problems: [], code: null, config_file: null, note: null, source: null,
  };
}

function metric(best: number): Model<"MetricSummaryView"> {
  return {
    tag: "loss", last: best + 0.1, last_step: 10, best, best_step: 9, mean_last_n: null, points: 10, rewritten: 0,
    nonfinite: 0, duration_s: 60,
  };
}

const SUMMARY: Model<"SummaryView"> = {
  metrics: [{ tag: "loss", direction: "min" }],
  last_n: null,
  fields: ["last", "best"],
  columns: [{ name: "optimizer.lr", source: "config", seed: false }, { name: "session_config.rng_seed", source: "config", seed: true }],
  sessions: [
    { session_id: "lr0.1/s1", record: record("/a"), hyperparameters: { "optimizer.lr": 0.1, "session_config.rng_seed": 1 }, metrics: { loss: metric(0.5) }, group: "G1" },
    { session_id: "lr0.1/s2", record: record("/b"), hyperparameters: { "optimizer.lr": 0.1, "session_config.rng_seed": 2 }, metrics: { loss: metric(0.7) }, group: "G1" },
    { session_id: "lr0.3/s1", record: record("/c"), hyperparameters: { "optimizer.lr": 0.3, "session_config.rng_seed": 1 }, metrics: {}, group: "G2" },
  ],
  groups: [
    { name: "G1", hyperparameters: { "optimizer.lr": 0.1 }, members: ["lr0.1/s1", "lr0.1/s2"], seeds: ["1", "2"], varies: {},
      stats: [{ tag: "loss", field: "best", stats: { mean: 0.6, std: 0.141421, min: 0.5, max: 0.7, n: 2, nonfinite: 0, missing: 0 } }] },
    { name: "G2", hyperparameters: { "optimizer.lr": 0.3 }, members: ["lr0.3/s1"], seeds: ["1"], varies: {}, stats: [] },
  ],
  seed_keys: ["session_config.rng_seed"],
  shared: { "session_config.max_iterations": 10 },
  unknown_config_sessions: [],
  ignored_keys: [],
  sort: null,
  problems: ["lr0.3/s1: loss is not written by this session"],
  sources: [], not_here: [],
  tensorboard_command: null,
};

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/missions") return json({ items: [{ mission: "sweep-1" }, { mission: "sweep-2" }], next_cursor: null, unreachable_hosts: [], warnings: [] });
    return answer(url, sent);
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

const summaries = (sent: Asked[]) => sent.filter((request) => request.url.pathname === "/api/v1/comparisons/summary");

test("with nothing picked the page says what to pick and asks nothing", async () => {
  const { sent } = renderAt("/comparisons", () => undefined);
  expect(await screen.findByText("Pick missions to compare their sessions.")).toBeTruthy();
  expect(summaries(sent)).toHaveLength(0);
});

test("a comparison shows its seed groups, its sessions, the shared config and its problems", async () => {
  const { sent } = renderAt("/comparisons?mission=sweep-1&metric=loss%3Amin", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json(SUMMARY) : undefined,
  );
  const groups = await screen.findByRole("table", { name: "Seed groups" });
  expect(within(groups).getByText("0.6 ± 0.141421 (n=2)")).toBeTruthy();
  expect(within(groups).queryByText("session_config.rng_seed")).toBeNull();          // not a group's column
  const sessions = screen.getByRole("table", { name: "Sessions" });
  expect(within(sessions).getByText("session_config.rng_seed")).toBeTruthy();
  expect(within(sessions).getByText("lr0.3/s1")).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "Problems" })).getByText("lr0.3/s1: loss is not written by this session")).toBeTruthy();
  fireEvent.click(screen.getByText("Shared by every session (1 keys)"));
  expect(await screen.findByText("session_config.max_iterations = 10")).toBeTruthy();
  const query = summaries(sent)[0]?.url.searchParams;
  expect(query?.getAll("mission")).toEqual(["sweep-1"]);
  expect(query?.getAll("metric")).toEqual(["loss:min"]);
  expect(query?.get("seed_groups")).toBe("true");
});

test("sessions are ordered by a metric when its header is clicked", async () => {
  renderAt("/comparisons?mission=sweep-1", (url) => (url.pathname === "/api/v1/comparisons/summary" ? json(SUMMARY) : undefined));
  const sessions = await screen.findByRole("table", { name: "Sessions" });
  fireEvent.click(within(sessions).getByText(/^loss best/));
  const ids = () => within(sessions).getAllByRole("row").slice(1).map((row) => row.querySelector("code")?.textContent);
  // `loss` is a min metric: lowest first; a session without it last.
  await waitFor(() => expect(ids()).toEqual(["lr0.1/s1", "lr0.1/s2", "lr0.3/s1"]));
  fireEvent.click(within(sessions).getByText(/^loss best/));
  await waitFor(() => expect(ids()).toEqual(["lr0.1/s2", "lr0.1/s1", "lr0.3/s1"]));
});

test("a max metric is ordered highest first", async () => {
  const accuracy = { ...SUMMARY, metrics: [{ tag: "loss", direction: "max" }] };
  renderAt("/comparisons?mission=sweep-1", (url) => (url.pathname === "/api/v1/comparisons/summary" ? json(accuracy) : undefined));
  const sessions = await screen.findByRole("table", { name: "Sessions" });
  fireEvent.click(within(sessions).getByText(/^loss best/));
  const ids = () => within(sessions).getAllByRole("row").slice(1).map((row) => row.querySelector("code")?.textContent);
  await waitFor(() => expect(ids()).toEqual(["lr0.1/s2", "lr0.1/s1", "lr0.3/s1"]));
});

test("picking turns seed groups off in the address and asks again", async () => {
  const { router, sent } = renderAt("/comparisons?mission=sweep-1", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json({ ...SUMMARY, groups: null }) : undefined,
  );
  await screen.findByRole("table", { name: "Sessions" });
  expect(screen.queryByRole("table", { name: "Seed groups" })).toBeNull();
  fireEvent.click(screen.getByLabelText("Seed groups"));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ seed_groups: false }));
  await waitFor(() => expect(summaries(sent).at(-1)?.url.searchParams.get("seed_groups")).toBe("false"));
});

test("what the bridge cannot compare is said", async () => {
  renderAt("/comparisons?mission=sweep-9", (url) =>
    url.pathname === "/api/v1/comparisons/summary"
      ? json({ code: "invalid", message: "sweep-9 ran on cluster; fetch it first (`naavik fetch sweep-9`)", problems: [] }, 422)
      : undefined,
  );
  expect(await screen.findByText(/naavik fetch sweep-9/)).toBeTruthy();
});

const CURVES: Model<"CurvesUpdateView"> = {
  reset: true, lines: [], bands: [], notes: [], cursor: "c1",
  curves: {
    quantity: "loss", bucket_width: 32, first_iteration: null, last_iteration: null, cursor: "c1",
    lines: [{
      session_id: "lr0.1/s1", group: null, values: 4000, nonfinite: 0, removed: [],
      buckets: [{ start: 1, count: 32, nonfinite: 0, mean: 1, low: 0.5, low_iteration: 30, high: 2, high_iteration: 2,
        first_value: 1, first_value_iteration: 1, last_value: 0.6, last_value_iteration: 32 }],
    }],
    bands: [],
    notes: ["lr0.1/s1: 4000 values shown as 125 buckets of 32 iterations", "lr0.3/s1: loss is not written by this session"],
  },
};

const curvesAsked = (sent: Asked[]) => sent.filter((request) => request.url.pathname === "/api/v1/presentation/curves");

test("a comparison draws the curves of its first metrics and says what they reduce and leave out", async () => {
  const { sent } = renderAt("/comparisons?mission=sweep-1", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json(SUMMARY) : url.pathname === "/api/v1/presentation/curves" ? json(CURVES) : undefined,
  );
  const figure = await screen.findByRole("figure", { name: "loss curves" });
  const notes = within(figure).getByRole("list", { name: "loss curves: notes" });
  expect(within(notes).getByText("lr0.1/s1: 4000 values shown as 125 buckets of 32 iterations")).toBeTruthy();
  expect(within(notes).getByText("lr0.3/s1: loss is not written by this session")).toBeTruthy();
  const query = curvesAsked(sent)[0]?.url.searchParams;
  expect(query?.get("quantity")).toBe("loss");
  expect(query?.getAll("mission")).toEqual(["sweep-1"]);
  expect(query?.get("cursor")).toBeNull();                                     // whole at first: no cursor yet
});

test("the tags drawn are kept in the address and asked for", async () => {
  const { sent } = renderAt("/comparisons?mission=sweep-1&curve=acc", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json(SUMMARY)
      : url.pathname === "/api/v1/presentation/curves" ? json({ ...CURVES, curves: { ...CURVES.curves!, quantity: "acc", lines: [], notes: [] } }) : undefined,
  );
  expect(await screen.findByRole("figure", { name: "acc curves" })).toBeTruthy();
  expect(curvesAsked(sent)[0]?.url.searchParams.get("quantity")).toBe("acc");
});

test("with no metric reported there is no curve to draw, and none is asked for", async () => {
  const { sent } = renderAt("/comparisons?mission=sweep-1", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json({ ...SUMMARY, metrics: [], fields: [] }) : undefined,
  );
  expect(await screen.findByText("no tag to draw")).toBeTruthy();
  expect(curvesAsked(sent)).toHaveLength(0);
});

test("a mission not fetched yet offers to fetch its metrics, without checkpoints or logs", async () => {
  const refused = {
    code: "not_fetched", message: "--mission sweep-2 ran on cluster; fetch it first",
    problems: [{ kind: "missing_reference", message: "--mission sweep-2 ran on cluster; fetch it first",
                 location: { file: null, path: ["mission", 1] } }],
  };
  const { sent } = renderAt("/comparisons?mission=sweep-1&mission=sweep-2", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json(refused, 409) : undefined,
  );
  expect(await screen.findByText("Not fetched yet")).toBeTruthy();
  expect(screen.queryByText("Fetch sweep-1's metrics")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Fetch sweep-2's metrics" }));
  await waitFor(() => expect(sent.some((request) => request.url.pathname === "/api/v1/operations/fetch/prepare")).toBe(true));
  const prepare = sent.find((request) => request.url.pathname === "/api/v1/operations/fetch/prepare");
  expect(prepare?.body).toEqual({ mission: "sweep-2", state: "all", checkpoints: "none", logs: false });
});

test("a mission not fetched yet is fetched with one click: started and followed at once, nothing to confirm", async () => {
  const refused = {
    code: "not_fetched", message: "--mission sweep-2 ran on cluster; fetch it first",
    problems: [{ kind: "missing_reference", message: "--mission sweep-2 ran on cluster; fetch it first",
                 location: { file: null, path: ["mission", 1] } }],
  };
  const summary = { kind: "fetch", mission: "sweep-2", would_do: ["fetch sweep-2's metrics"], files: 40, bytes_to_fetch: 4096,
    total_bytes: 4096, present: 0, present_bytes: 0 };
  const running = { operation: "op-1", kind: "fetch", mission: "sweep-2", state: "running", summary, created: "2026-12-23T10:00:00Z",
    finished: null, cancel_requested: false, result: null, error: null, question: null };
  const { sent } = renderAt("/comparisons?mission=sweep-1&mission=sweep-2", (url) => {
    if (url.pathname === "/api/v1/comparisons/summary") return json(refused, 409);
    if (url.pathname === "/api/v1/operations/fetch/prepare") {
      return json({ prepared: "p1", kind: "fetch", mission: "sweep-2", expires: "2026-12-23T10:10:00Z", summary, warnings: [] });
    }
    if (url.pathname === "/api/v1/operations/fetch") return json(running, 202);
    if (url.pathname === "/api/v1/operations/op-1") return json(running);
    return undefined;
  });

  fireEvent.click(await screen.findByRole("button", { name: "Fetch sweep-2's metrics" }));

  const followed = await screen.findByRole("dialog", { name: "Fetch sweep-2's metrics" });
  expect(sent.filter((request) => request.url.pathname === "/api/v1/operations/fetch").map((request) => request.body)).toEqual([{ prepared: "p1" }]);
  expect(within(followed).queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(within(followed).queryByText("Planned actions (checked again at start):")).toBeNull();
});

test("a mission read from a fetched copy says from where and when, and can be fetched again", async () => {
  const sources: Model<"MissionSourceView">[] = [
    { mission: "sweep-1", path: "/here/sweep-1", fetched: false, host: null, fetched_at: null },
    { mission: "sweep-2", path: "/repo/hpc-results/sweep-2", fetched: true, host: "cluster", fetched_at: "2026-11-28T10:00:00+00:00" },
  ];
  renderAt("/comparisons?mission=sweep-1&mission=sweep-2", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json({ ...SUMMARY, sources }) : undefined,
  );
  const copies = await screen.findByLabelText("Fetched copies");
  expect(within(copies).getByText(/is read from a copy fetched from cluster at/)).toBeTruthy();
  expect(within(copies).getByRole("button", { name: "Fetch sweep-2 again" })).toBeTruthy();
  expect(within(copies).queryByText("sweep-1")).toBeNull();                      // read where it ran
});

test("a comparison gives the command that shows its sessions in TensorBoard, and none without one", async () => {
  const command = "tensorboard --logdir_spec 'lr0.1/s1:/a,lr0.1/s2:/b'";
  renderAt("/comparisons?mission=sweep-1", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json({ ...SUMMARY, tensorboard_command: command }) : undefined,
  );
  expect((await screen.findByLabelText("The TensorBoard command")).textContent).toBe(command);
  expect(screen.getByRole("button", { name: "Copy the command" })).toBeTruthy();
  cleanup();
  renderAt("/comparisons?mission=sweep-1", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json({ ...SUMMARY, tensorboard_command: null }) : undefined,
  );
  await screen.findByRole("table", { name: "Sessions" });
  expect(screen.queryByLabelText("The TensorBoard command")).toBeNull();
});

test("analyses of checkpoints at several training iterations are also drawn across those checkpoints", async () => {
  const analyses: Model<"SummaryView"> = {
    ...SUMMARY,
    groups: null,
    fields: ["last", "best", "mean_last_n"],
    last_n: 5,
    columns: [{ name: "source iteration", source: "config", seed: false }],
    sessions: [
      { ...SUMMARY.sessions[0]!, session_id: "at-100", hyperparameters: { "source iteration": 100 } },
      { ...SUMMARY.sessions[1]!, session_id: "at-200", hyperparameters: { "source iteration": 200 } },
    ],
  };
  const across: Model<"AcrossView"> = {
    quantity: "loss", field: "mean_last_n", x: "source iteration", notes: [],
    lines: [{ name: "loss", settings: {}, points: [{ x: 100, sessions: 1, mean: 0.6, deviation: null, low: 0.6, high: 0.6 },
      { x: 200, sessions: 1, mean: 0.4, deviation: null, low: 0.4, high: 0.4 }] }],
  };
  const { sent } = renderAt("/comparisons?mission=analysis-1&last_n=5", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json(analyses) : url.pathname === "/api/v1/presentation/across" ? json(across) : undefined);
  const asked = () => sent.filter((request) => request.url.pathname === "/api/v1/presentation/across").map((request) => request.url.searchParams);
  const section = await screen.findByLabelText("Across checkpoints");
  expect(await within(section).findByRole("figure", { name: "loss across checkpoints" })).toBeTruthy();
  expect(within(section).getByText("loss mean5")).toBeTruthy();                // the mean of the last points when reported
  expect([asked()[0]?.get("x"), asked()[0]?.get("field"), asked()[0]?.get("last_n")]).toEqual(["source iteration", "mean_last_n", "5"]);
  fireEvent.click(within(section).getByText("best"));
  expect(await within(section).findByText("loss best")).toBeTruthy();
  await waitFor(() => expect([asked().at(-1)?.get("field"), asked().at(-1)?.get("best")]).toEqual(["best", "min"]));   // loss:min
  fireEvent.click(within(section).getByText("mean of all"));                   // of all of an analysis's values: not a summary's field
  expect(await within(section).findByText("loss mean of all")).toBeTruthy();
  await waitFor(() => expect(asked().at(-1)?.get("field")).toBe("mean"));
});

test("sessions that analysed no checkpoints, or all at one iteration, are not drawn across checkpoints", async () => {
  renderAt("/comparisons?mission=sweep-1", (url) => (url.pathname === "/api/v1/comparisons/summary" ? json(SUMMARY) : undefined));
  await screen.findByRole("table", { name: "Sessions" });
  expect(screen.queryByLabelText("Across checkpoints")).toBeNull();
});

test("each launch compared links up to its mission's overview, opened on the first run picked of it", async () => {
  const file = "campaigns/vit/missions/sweep.yaml";
  const status = {
    mission: { ...launchOf("sweep-1", "2026-12-01T09:00:00Z"), launched_file: file, file_now: file },
    host: { transport: "ssh", name: "cluster" }, problem: null, warnings: [], experiments: [], steps: [],
  };
  const { router } = renderAt("/comparisons?mission=sweep-1&experiment=sweep-1%2Fprobes%2Flr%2F001&metric=loss%3Amin", (url) =>
    url.pathname === "/api/v1/comparisons/summary" ? json(SUMMARY) : url.pathname === "/api/v1/missions/sweep-1" ? json(status) : undefined,
  );

  const up = await screen.findByRole("link", { name: /^The overview of mission / });

  expect(up.getAttribute("href")).toBe(router.buildLocation(overviewLink(file, { experiment: "sweep-1/probes/lr/001" })).href);
});
