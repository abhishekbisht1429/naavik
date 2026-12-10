import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import type { Mission } from "../missions/draft";
import { latestOfEach, picksOf } from "./checkpointGrid";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const SOURCE = "train-20261129T090000Z-0123456789ab";
const ANALYSIS = "configs/analysis.yaml";

function checkpoint(iteration: number | null): Model<"CheckpointView"> {
  return { path: `/runs/iteration_${String(iteration)}`, iteration, total_iterations: 4, created_at: null };
}

const LISTED: Model<"MissionCheckpointsView"> = {
  warnings: [],
  mission: SOURCE,
  where: "on cluster (read-only)",
  experiments: [
    { experiment: "cpu/seeds/000", variant: [], checkpoints: [checkpoint(2), checkpoint(4)] },
    { experiment: "cpu/seeds/001", variant: [], checkpoints: [checkpoint(null)] },
    { experiment: "cpu/seeds/002", variant: [], checkpoints: [] },
  ],
};

test("picks become each experiment's iterations, in order; the latest of each is the newest it has", () => {
  expect(picksOf(new Set(["4@cpu/seeds/000", "2@cpu/seeds/000", "2@a@b"]))).toEqual({ "cpu/seeds/000": [2, 4], "a@b": [2] });
  expect([...latestOfEach(LISTED)]).toEqual(["4@cpu/seeds/000"]);
});

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  // No campaign unless the test answers otherwise.
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META)
    : answer(url, sent) ?? (url.pathname === "/api/v1/campaigns" ? json([]) : undefined)));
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
  return bridge;
}

const DRAFT: Mission = {
  format_version: 1,
  name: "analysis",
  project_file: "naavik-project.yaml",
  base: { config_file: ANALYSIS },
  jobs: { analysis: { recipes: [{ name: "at-2", from_mission: { id: SOURCE, experiments: ["cpu/seeds/000"], checkpoint: [2] } }] } },
};

test("an analysis of picked checkpoints opens in the builder, each experiment naming what it analyses", async () => {
  const picks = encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }));
  const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}`, (url, sent) => {
    if (url.pathname === "/api/v1/mission-draft/analysis") return json(DRAFT);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") {
      const mission = (sent.body as { mission: Mission }).mission;
      const analysed = JSON.stringify(mission).includes("from_mission");
      return json({
        warnings: [],
        experiments: analysed
          ? [{ name: "analysis/at-2/000", group: "analysis", experiment: "at-2", variant: [], config_file: null,
               source: { mission: SOURCE, experiment: "cpu/seeds/000", iteration: 2, checkpoint: "/runs/iteration_2" } }]
          : [],
        problems: [],
      });
    }
    return undefined;
  });
  const analysed = await screen.findByLabelText("Checkpoints analysed");
  expect(within(analysed).getByText(SOURCE)).toBeTruthy();
  expect(within(analysed).getByText(/cpu\/seeds\/000 · checkpoint 2/)).toBeTruthy();
  const table = await screen.findByRole("table", { name: "Experiments" });
  expect(await within(table).findByText("cpu/seeds/000 @ 2")).toBeTruthy();
  const asked = bridge.sent.find((item) => item.url.pathname === "/api/v1/mission-draft/analysis");
  expect(asked?.body).toEqual({ session_file: ANALYSIS, mission: SOURCE, picks: { "cpu/seeds/000": [2] } });

  fireEvent.click(within(analysed).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByLabelText("Checkpoints analysed")).toBeNull());
  await waitFor(() => {
    const last = bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").at(-1);
    expect(JSON.stringify(last?.body)).not.toContain("from_mission");
  }, { timeout: 3000 });
});

test("picked checkpoints that cannot be read are said, not guessed", async () => {
  for (const picks of ["nope", encodeURIComponent('{"cpu/seeds/000":[1.5]}'), encodeURIComponent("{}")]) {
    const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}`, () => undefined);
    expect(await screen.findByText("Could not read the picked checkpoints")).toBeTruthy();
    expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/mission-draft/analysis")).toBe(false);
    cleanup();
  }
});

function renderAnalysis(host: string, listed: string[]) {
  const picks = encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }));
  return renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}&host=${host}`, (url) => {
    if (url.pathname === "/api/v1/mission-draft/analysis") return json(DRAFT);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") {
      return json({ warnings: [], items: listed.map((name) => ({ name, transport: "local", scheduler: "host", problem: null })) });
    }
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  });
}

function previewedFor(bridge: ReturnType<typeof renderAt>): (string | null | undefined)[] {
  return bridge.sent
    .filter((item) => item.url.pathname === "/api/v1/mission-files/preview")
    .map((item) => (item.body as { host?: string | null }).host);
}

test("an analysis is previewed first for the host its mission was launched with, and can be changed", async () => {
  const bridge = renderAnalysis("cluster", ["workstation", "cluster"]);
  const select = await screen.findByRole("combobox", { name: "Preview host" });
  await waitFor(() => expect(select).toHaveProperty("value", "cluster"));
  await waitFor(() => expect(previewedFor(bridge).at(-1)).toBe("cluster"), { timeout: 3000 });
  fireEvent.click(select);
  // The dropdown is still opening (hidden) when it is clicked.
  fireEvent.click(await screen.findByRole("option", { name: "workstation", hidden: true }));
  await waitFor(() => expect(previewedFor(bridge).at(-1)).toBe("workstation"), { timeout: 3000 });
});

test("a preview host the hosts file no longer lists is said, and the default host used", async () => {
  const bridge = renderAnalysis("gone", ["cluster"]);
  expect(await screen.findByText(/which the hosts file no longer lists/)).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Preview host" })).toHaveProperty("value", "");
  await waitFor(() => expect(previewedFor(bridge).length).toBeGreaterThan(0), { timeout: 3000 });
  expect(previewedFor(bridge).every((host) => host === null || host === undefined)).toBe(true);
});

function sourceStatus(active = false) {
  return {
    warnings: [],
    mission: { mission: SOURCE, created: null, host: null, launched_with_host: null, batch_dir: null, description: null,
               experiment_count: 3, status: "completed", error: null, origin: "local", submitted_from: null, now: null,
               problem: null, attempts: [], active },
    host: { transport: "local", name: "this-machine" },
    problem: null,
    experiments: [],
    steps: [],
  };
}

const SWEEP: Model<"MissionCheckpointsView"> = {
  warnings: [],
  mission: SOURCE,
  where: "here",
  experiments: [
    { experiment: "lr1/s1", variant: [{ address: { path: ["lr"] }, value: 1 }, { address: { path: ["seed"] }, value: 1 }], checkpoints: [checkpoint(2), checkpoint(4)] },
    { experiment: "lr1/s2", variant: [{ address: { path: ["lr"] }, value: 1 }, { address: { path: ["seed"] }, value: 2 }], checkpoints: [checkpoint(2)] },
    { experiment: "lr2/s1", variant: [{ address: { path: ["lr"] }, value: 2 }, { address: { path: ["seed"] }, value: 1 }], checkpoints: [checkpoint(4), checkpoint(null)] },
  ],
};

const NO_ANALYSES = { items: [], next_cursor: null, unreachable_hosts: [], warnings: [] };

const answerNone = (url: URL) => (url.pathname === "/api/v1/missions" ? json(NO_ANALYSES) : undefined);

/** The launch's pages answered: `analyses` first, then its status, checkpoints, files, hosts and checks. */
function answering(analyses: (url: URL) => Response | undefined, active = false) {
  return (url: URL) => {
    const answered = analyses(url);
    if (answered) return answered;
    if (url.pathname === `/api/v1/missions/${SOURCE}`) return json(sourceStatus(active));
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`) return json(SWEEP);
    if (url.pathname === "/api/v1/configs") {
      return json([{ path: "configs/train.yaml", problem: null, session_type: "training" }, { path: ANALYSIS, problem: null, session_type: "analysis" }]);
    }
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname.startsWith("/api/v1/mission-draft/")) return json(DRAFT);
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  };
}

/** The launch's analysis page, its checkpoints listed. */
async function listedGrid(analyses: (url: URL) => Response | undefined = answerNone, active = false) {
  const { router } = renderWithRouter(`/launches/${SOURCE}/analysis`, answering(analyses, active));
  return { router, grid: await screen.findByRole("table", { name: "Checkpoints" }) };
}

/** The results of the analysis `ANALYSIS` on the launch's checkpoints. */
async function resultsGrid(analyses: (url: URL) => Response | undefined) {
  const { router } = renderWithRouter(`/launches/${SOURCE}/analysis/results?file=${encodeURIComponent(ANALYSIS)}`, answering(analyses));
  return { router, grid: await screen.findByRole("table", { name: "Checkpoints" }) };
}

const card = () => screen.getByRole("region", { name: `Analysis ${ANALYSIS}` });

function renderWithRouter(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url, sent)));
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

const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;

test("a mission's checkpoints are a grid of iterations by experiments, picked by cell, row or column", async () => {
  const { grid } = await listedGrid();
  const rows = within(grid).getAllByRole("row");
  expect(rows.map((row) => row.querySelector("th")?.textContent)).toEqual(["Iteration", "2", "4", "unknown"]);
  expect(within(grid).getByText("lr=1, seed=2")).toBeTruthy();
  expect(within(grid).getByText("1 without an iteration, not pickable")).toBeTruthy();
  expect(within(grid).queryByRole("checkbox", { name: "Pick lr2/s1 at 2" })).toBeNull();     // it saved none at 2

  fireEvent.click(box("Pick every checkpoint at 2"));
  expect([box("Pick lr1/s1 at 2").checked, box("Pick lr1/s2 at 2").checked, box("Pick lr1/s1 at 4").checked]).toEqual([true, true, false]);
  fireEvent.click(box("Pick every checkpoint of lr1/s1"));
  expect(box("Pick lr1/s1 at 4").checked).toBe(true);
  fireEvent.click(box("Pick every checkpoint of lr1/s1"));                                        // all picked: unpicked
  expect([box("Pick lr1/s1 at 2").checked, box("Pick lr1/s1 at 4").checked, box("Pick lr1/s2 at 2").checked]).toEqual([false, false, true]);
  expect(within(card()).getByRole("link", { name: "Analyse picked (1)" })).toBeTruthy();
});

test("a sweep over several settings groups its columns by one of them, and a group is picked whole", async () => {
  await listedGrid();
  const group = screen.getByRole("combobox", { name: "Group columns by" });
  fireEvent.click(group);
  fireEvent.click(await screen.findByRole("option", { name: "lr", hidden: true }));
  const grid = screen.getByRole("table", { name: "Checkpoints" });
  expect(within(grid).getByText("lr=1")).toBeTruthy();
  expect(within(grid).getAllByText("seed=1")).toHaveLength(2);
  fireEvent.click(box("Pick every checkpoint of lr=1"));
  expect(within(card()).getByRole("link", { name: "Analyse picked (3)" })).toBeTruthy();
});

test("the checkpoints picked open the analysis builder with each experiment's iterations", async () => {
  const { router } = await listedGrid();
  fireEvent.click(box("Pick every checkpoint at 4"));
  fireEvent.click(box("Pick lr1/s2 at 2"));
  expect(screen.queryByRole("region", { name: "Analysis configs/train.yaml" })).toBeNull();      // only analysis files
  fireEvent.click(await within(card()).findByRole("link", { name: "Analyse picked (3)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({
    from: ANALYSIS, analyse: SOURCE, picks: { "lr1/s1": [4], "lr1/s2": [2], "lr2/s1": [4] },
  });
});

test("checkpoints are picked by a rule: what it matches is said, and picking replaces the picks", async () => {
  const { router } = await listedGrid();
  fireEvent.click(box("Pick lr1/s2 at 2"));
  fireEvent.click(screen.getByRole("button", { name: "Pick by rule" }));
  const rule = screen.getByRole("group", { name: "Pick by rule" });
  expect(within(rule).getByText("give at least one part of the rule")).toBeTruthy();
  expect(within(rule).getByRole("button", { name: "Pick matching" })).toHaveProperty("disabled", true);

  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 2 checkpoints in 2 experiments");
  fireEvent.click(within(rule).getByRole("button", { name: "Pick matching" }));
  expect([box("Pick lr1/s1 at 4").checked, box("Pick lr2/s1 at 4").checked, box("Pick lr1/s2 at 2").checked]).toEqual([true, true, false]);

  fireEvent.click(await within(card()).findByRole("link", { name: "Analyse picked (2)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({ picks: { "lr1/s1": [4], "lr2/s1": [4] } });
});

test("a rule that can match nothing says why, and one that matches nothing picks nothing", async () => {
  await listedGrid();
  fireEvent.click(screen.getByRole("button", { name: "Pick by rule" }));
  const rule = screen.getByRole("group", { name: "Pick by rule" });
  fireEvent.change(within(rule).getByLabelText("From iteration"), { target: { value: "4" } });
  fireEvent.change(within(rule).getByLabelText("To iteration"), { target: { value: "2" } });
  expect(within(rule).getByText("at_least is more than at_most, so nothing can match")).toBeTruthy();
  fireEvent.change(within(rule).getByLabelText("To iteration"), { target: { value: "" } });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "3" } });
  expect(within(rule).getByLabelText("What the rule matches").textContent).toBe("matches 0 checkpoints in 0 experiments");
  expect(within(rule).getByRole("button", { name: "Pick matching" })).toHaveProperty("disabled", true);
});

function analysisSession(id: string, experiment: string, iteration: number, acc: number, loss: number): Model<"SummaryView">["sessions"][number] {
  const metric = (tag: string, value: number) => ({
    tag, last: value, last_step: 1, best: value, best_step: 1, mean_last_n: null, points: 1, rewritten: 0, nonfinite: 0, duration_s: 1,
  });
  return {
    session_id: id, group: null, hyperparameters: {}, metrics: { acc: metric("acc", acc), loss: metric("loss", loss) },
    record: {
      session_dir: `/repo/hpc-results/eval-1/tasks/${id}`, task: id, variant: {}, extensions: 0, writers: [], attempts: [], rewritten: {},
      problems: [], code: null, config_file: ANALYSIS, note: null,
      source: { mission: SOURCE, experiment, iteration, checkpoint: `/runs/${experiment}/${iteration}` },
    },
  };
}

const ANALYSED: Model<"SummaryView"> = {
  metrics: [{ tag: "acc", direction: null }, { tag: "loss", direction: null }], last_n: null, fields: ["last", "best"],
  columns: [], groups: null, seed_keys: [], shared: {}, unknown_config_sessions: [], ignored_keys: [], sort: null, problems: [],
  tensorboard_command: null,
  sources: [{ mission: "eval-1", path: "/repo/hpc-results/eval-1", fetched: true, host: null, fetched_at: null }],
  sessions: [analysisSession("eval/test/000", "lr1/s1", 4, 0.71, 0.3), analysisSession("eval/test/001", "lr2/s1", 4, 0.64, 0.5)],
};

function answerAnalyses(asked: URL[], summary = ANALYSED) {
  return (url: URL) => {
    if (url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true") return json(NO_ANALYSES);
    if (url.pathname === "/api/v1/missions") {
      asked.push(url);
      return json({ ...NO_ANALYSES, items: [{ mission: "eval-1" }] });
    }
    if (url.pathname === "/api/v1/comparisons/summary") {
      asked.push(url);
      return json(summary);
    }
    return undefined;
  };
}

test("the launches analysing a launch put an analysis's results in its checkpoint grid, linked to each analysis", async () => {
  const asked: URL[] = [];
  const { grid } = await resultsGrid(answerAnalyses(asked));
  const result = await within(grid).findByRole("link", { name: "0.71" });
  expect(result.getAttribute("href")).toBe("/launches/eval-1/experiments/eval/test/000");
  expect(within(grid).getByRole("link", { name: "0.64" })).toBeTruthy();
  expect(asked.find((url) => url.pathname === "/api/v1/missions")?.searchParams.get("analysing")).toBe(SOURCE);
  const compared = asked.find((url) => url.pathname === "/api/v1/comparisons/summary")!;
  expect([compared.searchParams.getAll("mission"), compared.searchParams.get("seed_groups")]).toEqual([["eval-1"], "false"]);
  expect(within(screen.getByRole("group", { name: "Launches shown" })).getByText("2 checkpoints")).toBeTruthy();

  fireEvent.click(screen.getByRole("combobox", { name: "Metric" }));
  fireEvent.click(await screen.findByRole("option", { name: "loss", hidden: true }));
  expect(await within(grid).findByRole("link", { name: "0.3" })).toBeTruthy();
  fireEvent.click(screen.getByText("lowest best"));
  expect(await within(grid).findByRole("link", { name: "0.3 ★" })).toBeTruthy();
  expect(within(grid).queryByRole("checkbox", { name: "Pick lr1/s1 at 4" })).toBeNull();     // picked on the analysis page
});

test("a launch no analysis has used yet says so, and that older analyses are not found here", async () => {
  await listedGrid();
  expect(await screen.findByText(/No analysis of these checkpoints found/)).toBeTruthy();
  expect(screen.getByText(/launched before receipts named what they analyse/)).toBeTruthy();
  expect(within(card()).getByText("Not analysed with yet.")).toBeTruthy();
});

test("two results marked in the grid open a comparison of their recorded data", async () => {
  const { grid } = await resultsGrid(answerAnalyses([]));
  await within(grid).findByRole("link", { name: "0.71" });
  const mark = (experiment: string) => within(grid).getByRole("button", { name: `Compare the recorded data of eval-1 · ${experiment}` });
  fireEvent.click(mark("eval/test/000"));
  const bar = screen.getByRole("group", { name: "Marked to compare" });
  expect(within(bar).getByText("mark another result to compare with")).toBeTruthy();
  expect(mark("eval/test/000").getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(mark("eval/test/001"));
  const link = within(bar).getByRole("link", { name: "Compare their recorded data" });
  const search = new URL(link.getAttribute("href")!, "http://x").searchParams;
  expect([search.get("a"), search.get("b")].map((value) => JSON.parse(value!))).toEqual([
    { mission: "eval-1", experiment: "eval/test/000" }, { mission: "eval-1", experiment: "eval/test/001" },
  ]);

  fireEvent.click(within(bar).getByRole("button", { name: "Clear" }));
  expect(screen.queryByRole("group", { name: "Marked to compare" })).toBeNull();
});

test("analyses without scalar metrics can be marked for comparison", async () => {
  const { grid } = await resultsGrid(answerAnalyses([], {
    ...ANALYSED,
    metrics: [],
    sessions: ANALYSED.sessions.map((session) => ({ ...session, metrics: {} })),
  }));
  const first = await within(grid).findByRole("button", { name: "Compare the recorded data of eval-1 · eval/test/000" });
  const second = within(grid).getByRole("button", { name: "Compare the recorded data of eval-1 · eval/test/001" });
  expect(within(grid).getAllByRole("link", { name: "Open analysis" })).toHaveLength(2);
  expect(screen.queryByRole("combobox", { name: "Metric" })).toBeNull();

  fireEvent.click(first);
  fireEvent.click(second);
  const link = screen.getByRole("link", { name: "Compare their recorded data" });
  const search = new URL(link.getAttribute("href")!, "http://x").searchParams;
  expect([search.get("a"), search.get("b")].map((value) => JSON.parse(value!))).toEqual([
    { mission: "eval-1", experiment: "eval/test/000" }, { mission: "eval-1", experiment: "eval/test/001" },
  ]);
});

test("a launch is analysed when it ends: the builder opens with an analysis run after it", async () => {
  const { router } = await listedGrid(answerNone, true);
  fireEvent.click(await within(card()).findByRole("link", { name: "Analyse when it ends" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({ from: ANALYSIS, analyse: SOURCE, afterIt: true });
  expect(router.state.location.search).not.toHaveProperty("picks");
});

const WHEN_IT_ENDS: Mission = {
  ...DRAFT,
  after: [SOURCE],
  jobs: { analysis: { recipes: [{ name: "when-it-ends", from_mission: { id: SOURCE, checkpoint: "latest" } }] } },
};

test("an analysis run after its training says each checkpoint is chosen when its task starts, and can stop waiting", async () => {
  const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&afterIt=true`, (url, sent) => {
    if (url.pathname === "/api/v1/mission-draft/analysis-after") return json(WHEN_IT_ENDS);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") {
      const mission = (sent.body as { mission: Mission }).mission;
      const after = Array.isArray(mission.after);
      return json({
        warnings: [],
        experiments: [{ name: "analysis/when-it-ends/000", group: "analysis", experiment: "when-it-ends", variant: [], config_file: null,
                        source: after
                          ? { mission: SOURCE, experiment: "cpu/seeds/000", iteration: null, checkpoint: null, chosen_at_start: { mission_dir: "/m" } }
                          : { mission: SOURCE, experiment: "cpu/seeds/000", iteration: 4, checkpoint: "/m/iteration_4" } }],
        problems: [],
      });
    }
    return undefined;
  });
  const analysed = await screen.findByLabelText("Checkpoints analysed");
  expect(within(analysed).getByText(/checkpoint latest · chosen when each task starts/)).toBeTruthy();
  const table = await screen.findByRole("table", { name: "Experiments" });
  expect(await within(table).findByText("cpu/seeds/000 @ newest, when it starts")).toBeTruthy();
  expect(bridge.sent.find((item) => item.url.pathname === "/api/v1/mission-draft/analysis-after")?.body)
    .toEqual({ session_file: ANALYSIS, mission: SOURCE });

  const waits = within(analysed).getByRole("switch", { name: "Run after it" });
  expect(waits).toHaveProperty("checked", true);
  fireEvent.click(waits);
  expect(await within(table).findByText("cpu/seeds/000 @ 4", {}, { timeout: 3000 })).toBeTruthy();
  const last = bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").at(-1);
  expect((last?.body as { mission: Mission }).mission).not.toHaveProperty("after");
});

test("an analysis not ended yet (one run after the mission waits for it) is named, looked up on its host", async () => {
  const answer = answerAnalyses([]);
  // As the bridge lists them: `active` is known only to a listing that looks on the hosts.
  await listedGrid((url) => {
    if (url.pathname !== "/api/v1/missions") return answer(url);
    return url.searchParams.get("active") === "true"
      ? json({ ...NO_ANALYSES, items: [{ mission: "eval-2", active: true }] })
      : json({ ...NO_ANALYSES, items: [{ mission: "eval-1", active: null }, { mission: "eval-2", active: null }] });
  });
  const pending = await screen.findByLabelText("Analyses not ended");
  expect(within(pending).getByRole("link", { name: "eval-2" }).getAttribute("href")).toBe("/launches/eval-2");
  expect(within(pending).queryByRole("link", { name: "eval-1" })).toBeNull();
});

test("a mission no analysis analyses is not looked up on its host", async () => {
  const asked: URL[] = [];
  await listedGrid((url) => {
    if (url.pathname !== "/api/v1/missions") return undefined;
    asked.push(url);
    return json(NO_ANALYSES);
  });
  await screen.findByText(/No analysis of these checkpoints found/);
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.some((url) => url.searchParams.get("active") === "true")).toBe(false);
});

const CAMPAIGN_ANALYSIS = "campaigns/ICML/sessions/analysis/attention.yaml";
const ICML = { name: "ICML", description: "", folder: "campaigns/ICML", problem: null, sessions: [], missions: [],
               shared_components: [], other_files: [] };

test.each([
  ["picked checkpoints", `analyse=${SOURCE}&picks=${encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }))}`,
   "/api/v1/mission-draft/analysis", DRAFT],
  ["when it ends", `analyse=${SOURCE}&afterIt=true`, "/api/v1/mission-draft/analysis-after", WHEN_IT_ENDS],
])("an analysis (%s) of a campaign's session file is saved in that campaign, in a file of its own", async (_, search, route, draft) => {
  renderAt(`/mission-files/new?from=${CAMPAIGN_ANALYSIS}&${search}`, (url) => {
    if (url.pathname === route) return json(draft);
    if (url.pathname === "/api/v1/campaigns") return json([ICML]);
    if (url.pathname === `/api/v1/session-addresses/${CAMPAIGN_ANALYSIS}`) return json({ path: CAMPAIGN_ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  });
  const path = await screen.findByLabelText("Mission file");
  // A file of its own in the launch-analysis folder: the session, the launch analysed, when it was opened.
  expect((path as HTMLInputElement).value).toMatch(/^campaigns\/ICML\/missions\/launch-analysis\/analysis-train-\d{8}T\d{6}Z\.yaml$/);
});

function gridFor(path: string) {
  return renderWithRouter(path, answering(answerNone));
}

test("the checkpoints are read from the host only once their section opens, and again on Refresh", async () => {
  const { asked } = gridFor(`/launches/${SOURCE}`);
  const readings = () => asked.filter((url) => url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`).length;
  const section = await screen.findByRole("button", { name: "Checkpoints" });
  expect(readings()).toBe(0);

  fireEvent.click(section);
  await screen.findByRole("table", { name: "Checkpoints" });
  expect(readings()).toBe(1);

  fireEvent.click(section);
  fireEvent.click(section);
  expect(readings()).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(readings()).toBe(2));
});

test("the launch page shows its checkpoints, picked and analysed on its analysis page", async () => {
  gridFor(`/launches/${SOURCE}`);
  fireEvent.click(await screen.findByRole("button", { name: "Checkpoints" }));
  const grid = await screen.findByRole("table", { name: "Checkpoints" });
  expect(within(grid).queryAllByRole("checkbox")).toHaveLength(0);
  expect(within(grid).getByLabelText("lr1/s1 at 4")).toBeTruthy();
  expect(within(grid).getByText("1 without an iteration")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Analyse these checkpoints" }).getAttribute("href")).toBe(`/launches/${SOURCE}/analysis`);
});

test("an address from before the analysis page opens it, the experiment's newest checkpoint picked", async () => {
  const { router } = gridFor(`/launches/${SOURCE}?analyseExperiment=lr1/s1`);
  await screen.findByRole("table", { name: "Checkpoints" });
  expect(router.state.location.pathname).toBe(`/launches/${SOURCE}/analysis`);
  const analyse = await within(card()).findByRole("link", { name: "Analyse picked (1)" });
  const search = new URL(analyse.getAttribute("href")!, "http://x").searchParams;
  expect(JSON.parse(search.get("picks")!)).toEqual({ "lr1/s1": [4] });
});

test("opened to analyse an experiment without a listed checkpoint, the grid says so and picks nothing", async () => {
  gridFor(`/launches/${SOURCE}/analysis?experiment=lr3/s1`);
  expect(await screen.findByText("lr3/s1 has no complete checkpoint listed here.")).toBeTruthy();
  expect(await within(card()).findByRole("button", { name: "Analyse picked (0)" })).toHaveProperty("disabled", true);
});

const BY_RULE: Mission = {
  ...DRAFT,
  jobs: { analysis: { recipes: [{ name: "checkpoints-by-rule", from_mission: {
    id: SOURCE, experiments: ["cpu/seeds/000"], checkpoint: { multiple_of: 1000, latest: 2 } } }] } },
};

test("an analysis of the checkpoints a rule chooses opens in the builder with the rule kept, said in words", async () => {
  const rule = encodeURIComponent(JSON.stringify({ multiple_of: 1000, latest: 2 }));
  const experiments = encodeURIComponent(JSON.stringify(["cpu/seeds/000"]));
  const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&rule=${rule}&experiments=${experiments}`, (url) => {
    if (url.pathname === "/api/v1/mission-draft/analysis-by-rule") return json(BY_RULE);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  });
  const analysed = await screen.findByLabelText("Checkpoints analysed");
  expect(within(analysed).getByText(/cpu\/seeds\/000 · checkpoint by rule: a multiple of 1000, each experiment's newest 2/)).toBeTruthy();
  const asked = bridge.sent.find((item) => item.url.pathname === "/api/v1/mission-draft/analysis-by-rule");
  expect(asked?.body).toEqual({ session_file: ANALYSIS, mission: SOURCE, rule: { multiple_of: 1000, latest: 2 }, experiments: ["cpu/seeds/000"] });
});

test("a rule that cannot be read is said, not guessed", async () => {
  for (const rule of ["nope", encodeURIComponent("{}"), encodeURIComponent('{"every":2}'), encodeURIComponent('{"latest":0}')]) {
    const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&rule=${rule}`, () => undefined);
    expect(await screen.findByText("Could not read the rule")).toBeTruthy();
    expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/mission-draft/analysis-by-rule")).toBe(false);
    cleanup();
  }
});

test("the checkpoints a rule matches are analysed with the rule kept", async () => {
  const { router } = await listedGrid();
  await screen.findByRole("region", { name: `Analysis ${ANALYSIS}` });
  expect(within(card()).queryByRole("link", { name: /Analyse matching/ })).toBeNull();     // only with the rule open
  fireEvent.click(screen.getByRole("button", { name: "Pick by rule" }));
  expect(within(card()).queryByRole("link", { name: /Analyse matching/ })).toBeNull();     // no rule given yet
  const rule = screen.getByRole("group", { name: "Pick by rule" });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  fireEvent.click(await within(card()).findByRole("link", { name: "Analyse matching (2)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({ from: ANALYSIS, analyse: SOURCE, rule: { multiple_of: 4 } });
  expect(router.state.location.search).not.toHaveProperty("experiments");
  expect(router.state.location.search).not.toHaveProperty("picks");
});
