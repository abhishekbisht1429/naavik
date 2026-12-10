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

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const SOURCE = "train-20261129T090000Z-0123456789ab";
const PROBE = "campaigns/vit/sessions/analysis/probe.yaml";
const ATTENTION = "configs/attention.yaml";
const GONE = "configs/gone.yaml";

function checkpoint(iteration: number | null): Model<"CheckpointView"> {
  return { path: `/runs/iteration_${String(iteration)}`, iteration, total_iterations: 4, created_at: null };
}

const SWEEP: Model<"MissionCheckpointsView"> = {
  warnings: [],
  mission: SOURCE,
  where: "on cluster (read-only)",
  experiments: [
    { experiment: "lr1/s1", variant: [{ address: { path: ["lr"] }, value: 1 }], checkpoints: [checkpoint(2), checkpoint(4)] },
    { experiment: "lr2/s1", variant: [{ address: { path: ["lr"] }, value: 2 }], checkpoints: [checkpoint(2), checkpoint(4)] },
  ],
};

function status(active = false) {
  return {
    warnings: [],
    mission: { mission: SOURCE, created: null, host: null, launched_with_host: "cluster", batch_dir: null, description: "lr sweep",
               experiment_count: 2, status: "completed", state: active ? "running" : "completed", active, error: null, origin: "local",
               submitted_from: null, now: null, problem: null, attempts: [], campaign: "vit", launched_file: null,
               mission_file_version: null, source_missions: [] },
    host: { transport: "ssh", name: "cluster" },
    problem: null,
    experiments: [],
    steps: [],
  };
}

function analysed(id: string, experiment: string, iteration: number, file: string | null, mission = "eval-1", acc = 0.5): Model<"SummaryView">["sessions"][number] {
  return {
    session_id: id, group: null, hyperparameters: {},
    metrics: { acc: { tag: "acc", last: acc, last_step: 1, best: acc, best_step: 1, mean_last_n: null, points: 1, rewritten: 0, nonfinite: 0, duration_s: 1 } },
    record: {
      session_dir: `/repo/hpc-results/${mission}/tasks/${id}`, task: id, variant: {}, extensions: 0, writers: [], attempts: [], rewritten: {},
      problems: [], code: null, config_file: file, note: null,
      source: { mission: SOURCE, experiment, iteration, checkpoint: `/runs/${experiment}/${iteration}` },
    },
  };
}

const SUMMARY: Model<"SummaryView"> = {
  metrics: [{ tag: "acc", direction: null }], last_n: null, fields: ["last", "best"],
  columns: [], groups: null, seed_keys: [], shared: {}, unknown_config_sessions: [], ignored_keys: [], sort: null, problems: [],
  tensorboard_command: null,
  sources: [{ mission: "eval-1", path: "/repo/hpc-results/eval-1", fetched: true, host: null, fetched_at: null }],
  sessions: [
    analysed("eval/probe/000", "lr1/s1", 4, PROBE),
    analysed("eval/probe/001", "lr2/s1", 4, PROBE),
    analysed("eval/gone/000", "lr1/s1", 2, GONE),
    // Names no file: its launch's one session file is the analysis.
    analysed("eval/attention/000", "lr2/s1", 4, null),
  ],
};

const NONE = { items: [], next_cursor: null, unreachable_hosts: [], warnings: [] };

const PREVIEWED = {
  warnings: [],
  experiments: [{ name: "analysis/at/000", group: "analysis", experiment: "at", variant: [], config_file: null, source: null }],
  problems: [],
};

interface Options {
  /** The launches analysing it (none: never analysed). */
  analyses?: { mission: string; one_session_file: string | null }[];
  preview?: (body: Record<string, unknown>) => unknown;
  active?: boolean;
  summary?: Model<"SummaryView">;
}

function renderAt(path: string, { analyses = [], preview = () => PREVIEWED, active = false, summary = SUMMARY }: Options = {}) {
  const bridge = fakeBridge((url: URL, sent: Sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/missions" && url.searchParams.get("active") === "true") return json(NONE);
    if (url.pathname === "/api/v1/missions") return json({ ...NONE, items: analyses });
    if (url.pathname === "/api/v1/comparisons/summary") return json(summary);
    if (url.pathname === `/api/v1/missions/${SOURCE}`) return json(status(active));
    if (url.pathname === `/api/v1/missions/${SOURCE}/checkpoints`) return json(SWEEP);
    if (url.pathname === "/api/v1/campaigns") {
      return json([{ name: "vit", description: "", folder: "campaigns/vit", problem: null, sessions: [], missions: [] }]);
    }
    if (url.pathname === "/api/v1/configs") {
      return json([
        { path: "configs/train.yaml", problem: null, session_type: "training" },
        { path: ATTENTION, problem: null, session_type: "analysis" },
        { path: PROBE, problem: null, session_type: "analysis" },
      ]);
    }
    if (url.pathname === "/api/v1/hosts") {
      return json({ warnings: [], items: [{ name: "cluster", transport: "ssh", scheduler: "slurm", problem: null }] });
    }
    if (url.pathname === "/api/v1/mission-draft/analysis" || url.pathname === "/api/v1/mission-draft/analysis-by-rule") {
      return json({ format_version: 1, name: "analysis", base: { config_file: (sent.body as { session_file: string }).session_file }, jobs: {} });
    }
    if (url.pathname === "/api/v1/mission-files/preview") return json(preview(sent.body as Record<string, unknown>));
    return undefined;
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

const ANALYSED = { analyses: [{ mission: "eval-1", one_session_file: ATTENTION }] };
const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const card = (file: string) => screen.getByRole("region", { name: `Analysis ${file}` });

test("a launch's page offers to analyse it, on its analysis page", async () => {
  const { router } = renderAt(`/launches/${SOURCE}`);
  fireEvent.click(await screen.findByRole("link", { name: "Analyse this launch" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/launches/${SOURCE}/analysis`));
  expect(await screen.findByRole("heading", { name: `Analyse launch ${SOURCE}` })).toBeTruthy();
  const summary = await screen.findByLabelText("Launch summary");
  expect(within(summary).getByText("2 experiments")).toBeTruthy();
  expect(within(summary).getByText(/lr sweep/)).toBeTruthy();
});

test("the grid says how many analyses analysed each checkpoint, and the analyses are cards, those analysed with first", async () => {
  renderAt(`/launches/${SOURCE}/analysis`, ANALYSED);
  const grid = await screen.findByRole("table", { name: "Checkpoints" });
  await waitFor(() => expect(within(grid).getAllByText("2 analyses")).toHaveLength(1));    // lr2/s1 at 4: probe and attention
  expect(within(grid).getAllByText("1 analysis")).toHaveLength(2);                          // lr1/s1 at 4 (probe) and at 2 (gone)
  const cards = screen.getAllByRole("region", { name: /^Analysis / }).map((item) => item.getAttribute("aria-label"));
  // All analysed with by one launch: the launch's campaign's first, then by file.
  expect(cards).toEqual([`Analysis ${PROBE}`, `Analysis ${ATTENTION}`, `Analysis ${GONE}`]);
  expect(within(card(PROBE)).getByText("Analysed 2 checkpoints in 1 launch.")).toBeTruthy();
  expect(within(card(PROBE)).getByText("vit")).toBeTruthy();                                // its campaign
  expect(within(card(ATTENTION)).getByText("Analysed 1 checkpoint in 1 launch.")).toBeTruthy();
  // A file the repository no longer has as an analysis session file: its results, but no new analysis with it.
  expect(within(card(GONE)).getByText("not an analysis session file here now")).toBeTruthy();
  expect(within(card(GONE)).queryByRole("button", { name: /Analyse picked/ })).toBeNull();
});

test("never analysed, every analysis session file is a card and nothing is counted on the grid", async () => {
  renderAt(`/launches/${SOURCE}/analysis`);
  const grid = await screen.findByRole("table", { name: "Checkpoints" });
  await screen.findByRole("region", { name: `Analysis ${PROBE}` });
  expect(within(card(PROBE)).getByText("Not analysed with yet.")).toBeTruthy();
  expect(within(grid).queryByText(/analys[ie]s?$/)).toBeNull();
  expect(screen.queryByRole("region", { name: "Analysis configs/train.yaml" })).toBeNull();    // a training session file
});

test("the opened analysis is checked against the picked checkpoints as a launch would be, on the launch's host", async () => {
  const { sent } = renderAt(`/launches/${SOURCE}/analysis`, ANALYSED);
  await screen.findByRole("table", { name: "Checkpoints" });
  const first = await screen.findByRole("region", { name: `Analysis ${PROBE}` });           // the first card is opened
  expect(await within(first).findByText(/Pick checkpoints \(or give a rule\)/)).toBeTruthy();
  fireEvent.click(box("Pick lr1/s1 at 4"));
  fireEvent.click(box("Pick lr1/s1 at 2"));
  expect(await within(first).findByText("Would launch 1 experiment on cluster.", {}, { timeout: 3000 })).toBeTruthy();
  const drafted = sent.filter((item) => item.url.pathname === "/api/v1/mission-draft/analysis").at(-1);
  expect(drafted?.body).toEqual({ session_file: PROBE, mission: SOURCE, picks: { "lr1/s1": [2, 4] } });
  const previewed = sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").at(-1)?.body as Record<string, unknown>;
  expect(previewed).toMatchObject({ host: "cluster", code_from: "working_tree", });
  expect(previewed.path).toMatch(/^campaigns\/vit\/missions\/launch-analysis\/analysis-train-\d{8}T\d{6}Z\.yaml$/);
  expect(within(first).getByText("Analysed 2 checkpoints in 1 launch; 1 of the 2 picked.")).toBeTruthy();

  // Another analysis opened: it is the one checked now, where a mission of its file goes previewed.
  fireEvent.click(within(card(ATTENTION)).getByRole("button", { name: "Check" }));
  expect(await within(card(ATTENTION)).findByText("Would launch 1 experiment on cluster.", {}, { timeout: 3000 })).toBeTruthy();
  expect(within(card(PROBE)).queryByText(/Would launch/)).toBeNull();
  const again = sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").at(-1)?.body as Record<string, unknown>;
  expect(again.path).toMatch(/^missions\/launch-analysis\/analysis-train-\d{8}T\d{6}Z\.yaml$/);
});

test("the opened analysis's checkpoints are lit on the grid", async () => {
  renderAt(`/launches/${SOURCE}/analysis`, ANALYSED);
  const grid = await screen.findByRole("table", { name: "Checkpoints" });
  await screen.findByRole("region", { name: `Analysis ${PROBE}` });
  const lit = () => [...grid.querySelectorAll("td[data-highlighted]")].map((cell) => cell.querySelector("input")?.getAttribute("aria-label")).sort();
  await waitFor(() => expect(lit()).toEqual(["Pick lr1/s1 at 4", "Pick lr2/s1 at 4"]));         // the probe's, opened first
  fireEvent.click(within(card(ATTENTION)).getByRole("button", { name: "Check" }));
  await waitFor(() => expect(lit()).toEqual(["Pick lr2/s1 at 4"]));
});

test("a check that finds problems says them; those that block only a launch of uncommitted files are left out", async () => {
  renderAt(`/launches/${SOURCE}/analysis`, {
    ...ANALYSED,
    preview: () => ({ warnings: [], experiments: [], problems: [
      { message: "cpu/seeds/000 has no checkpoint at 4", kind: "invalid", location: null },
      { message: "the session file is not committed", kind: "launch_only", location: null },
    ] }),
  });
  await screen.findByRole("table", { name: "Checkpoints" });
  fireEvent.click(box("Pick lr2/s1 at 4"));
  const first = await screen.findByRole("region", { name: `Analysis ${PROBE}` });
  expect(await within(first).findByText("Would not launch on cluster: 1 problem.", {}, { timeout: 3000 })).toBeTruthy();
  expect(within(first).getByText("cpu/seeds/000 has no checkpoint at 4")).toBeTruthy();
  expect(within(first).queryByText("the session file is not committed")).toBeNull();
});

test("a card's check leaves out how it is launched, and says a problem of many experiments once, at most five", async () => {
  const each = (count: number, message: string) => Array.from({ length: count }, (_, index) =>
    ({ message: `run/at-2-4/${String(index).padStart(3, "0")}: ${message}`, kind: "other", location: null }));
  renderAt(`/launches/${SOURCE}/analysis`, {
    ...ANALYSED,
    preview: () => ({ warnings: [], experiments: [], problems: [
      ...each(19, "session_config.device is 'cuda' but the group requests no GPUs").map((problem) => ({ ...problem, kind: "launch_setting" })),
      ...each(3, "the checkpoint has no model"),
      ...["a", "b", "c", "d", "e"].map((name) => ({ message: `problem ${name}`, kind: "invalid_value", location: null })),
    ] }),
  });
  await screen.findByRole("table", { name: "Checkpoints" });
  fireEvent.click(box("Pick lr2/s1 at 4"));
  const first = await screen.findByRole("region", { name: `Analysis ${PROBE}` });
  expect(await within(first).findByText("Would not launch on cluster: 6 problems.", {}, { timeout: 3000 })).toBeTruthy();
  expect(within(first).queryByText(/requests no GPUs/)).toBeNull();
  expect(within(first).getByText("3 experiments: the checkpoint has no model")).toBeTruthy();
  expect(within(first).getAllByRole("listitem").filter((item) => /^problem /.test(item.textContent ?? "")).length).toBe(4);
  expect(within(first).getByText(/and 1 more/)).toBeTruthy();
});

test("with nothing picked, a rule's checkpoints are checked, and each card starts an analysis with its own file", async () => {
  const { router, sent } = renderAt(`/launches/${SOURCE}/analysis`, ANALYSED);
  await screen.findByRole("table", { name: "Checkpoints" });
  fireEvent.click(screen.getByRole("button", { name: "Pick by rule" }));
  const rule = screen.getByRole("group", { name: "Pick by rule" });
  fireEvent.change(within(rule).getByLabelText("Iteration a multiple of"), { target: { value: "4" } });
  const first = await screen.findByRole("region", { name: `Analysis ${PROBE}` });
  expect(await within(first).findByText("Would launch 1 experiment on cluster.", {}, { timeout: 3000 })).toBeTruthy();
  expect(sent.filter((item) => item.url.pathname === "/api/v1/mission-draft/analysis-by-rule").at(-1)?.body)
    .toEqual({ session_file: PROBE, mission: SOURCE, rule: { multiple_of: 4 }, experiments: [] });

  fireEvent.click(within(card(ATTENTION)).getByRole("link", { name: "Analyse matching (2)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toMatchObject({ from: ATTENTION, analyse: SOURCE, rule: { multiple_of: 4 }, host: "cluster" });
});

test("opened from an experiment, its newest checkpoint is picked; analysing when the launch ends is offered while it runs", async () => {
  renderAt(`/launches/${SOURCE}/analysis?experiment=lr2/s1`, { active: true });
  await screen.findByRole("table", { name: "Checkpoints" });
  expect(box("Pick lr2/s1 at 4").checked).toBe(true);
  expect(screen.getByLabelText("Picked").textContent).toBe("1 checkpoint picked");
  const probe = await screen.findByRole("region", { name: `Analysis ${PROBE}` });
  const link = await within(probe).findByRole("link", { name: "Analyse picked (1)" });
  expect(JSON.parse(new URL(link.getAttribute("href")!, "http://x").searchParams.get("picks")!)).toEqual({ "lr2/s1": [4] });
  expect(within(probe).getByRole("link", { name: "Analyse when it ends" })).toBeTruthy();
});

test("an ended launch is not offered an analysis when it ends", async () => {
  renderAt(`/launches/${SOURCE}/analysis`);
  const probe = await screen.findByRole("region", { name: `Analysis ${PROBE}` });
  expect(within(probe).queryByRole("link", { name: "Analyse when it ends" })).toBeNull();
  expect(within(probe).queryByRole("button", { name: "Analyse when it ends" })).toBeNull();
});

const TWICE: Model<"SummaryView"> = {
  ...SUMMARY,
  sources: ["eval-1", "eval-2"].map((mission) => ({ mission, path: `/repo/hpc-results/${mission}`, fetched: true, host: null, fetched_at: null })),
  sessions: [
    analysed("eval/probe/000", "lr1/s1", 4, PROBE, "eval-1", 0.5),
    analysed("eval/probe/001", "lr2/s1", 4, PROBE, "eval-1", 0.6),
    analysed("eval/again/000", "lr1/s1", 4, PROBE, "eval-2", 0.9),
    analysed("eval/other/000", "lr1/s1", 2, ATTENTION, "eval-2", 0.1),
  ],
};
const TWO = { analyses: [{ mission: "eval-2", one_session_file: null }, { mission: "eval-1", one_session_file: null }], summary: TWICE };
const results = `/launches/${SOURCE}/analysis/results?file=${encodeURIComponent(PROBE)}`;

test("an analysed-with card opens its results: a checkpoint shows the newest launch's value, every launch that analysed with it listed", async () => {
  const { router } = renderAt(`/launches/${SOURCE}/analysis`, TWO);
  fireEvent.click(await within(await screen.findByRole("region", { name: `Analysis ${PROBE}` })).findByRole("link", { name: "View results" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/launches/${SOURCE}/analysis/results`));
  expect(router.state.location.search).toEqual({ file: PROBE });
  expect(await screen.findByRole("heading", { name: `Results of ${PROBE}` })).toBeTruthy();
  const grid = await screen.findByRole("table", { name: "Checkpoints" });
  expect(await within(grid).findByRole("link", { name: "0.9" })).toBeTruthy();          // lr1/s1 at 4: eval-2's, the newer
  expect(within(grid).getByRole("link", { name: "0.6" })).toBeTruthy();
  expect(within(grid).queryByRole("link", { name: "0.1" })).toBeNull();                  // another analysis's
  const shown = screen.getByRole("group", { name: "Launches shown" });
  expect(within(shown).getByText(/All 2 launches that analysed with it/)).toBeTruthy();
});

test("the launches shown are picked, kept in the address, and all shown again in one click", async () => {
  const { router } = renderAt(results, TWO);
  const grid = await screen.findByRole("table", { name: "Checkpoints" });
  await within(grid).findByRole("link", { name: "0.9" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Show eval-1" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ file: PROBE, launches: ["eval-1"] }));
  expect(await within(grid).findByRole("link", { name: "0.5" })).toBeTruthy();          // eval-1's own, the newer hidden
  expect(within(screen.getByRole("group", { name: "Launches shown" })).getByText(/1 launch of 2 shown/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show all" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ file: PROBE }));
  expect(await within(grid).findByRole("link", { name: "0.9" })).toBeTruthy();
});

test("the results open on the Comparisons page as exactly the sessions of that analysis", async () => {
  renderAt(results, TWO);
  const link = await screen.findByRole("link", { name: "Open these sessions in Comparisons" });
  const search = new URL(link.getAttribute("href")!, "http://x").searchParams;
  expect(JSON.parse(search.get("mission")!)).toEqual(["eval-2", "eval-1"]);
  expect(JSON.parse(search.get("experiment")!).sort()).toEqual(["eval-1/eval/probe/000", "eval-1/eval/probe/001", "eval-2/eval/again/000"]);
});

test("an analysis this launch has no results of says so", async () => {
  renderAt(`/launches/${SOURCE}/analysis/results?file=configs/never.yaml`, TWO);
  expect(await screen.findByText("No results of this analysis for this launch yet.")).toBeTruthy();
});

test("an analysis run with different settings shows one combination at a time, named as its settings", async () => {
  const split = (session: Model<"SummaryView">["sessions"][number], value: string) => ({ ...session, hyperparameters: { "data.split": value } });
  renderAt(results, { ...TWO, summary: {
    ...TWICE,
    columns: [{ name: "data.split", source: "config", seed: false }],
    sessions: [split(TWICE.sessions[0]!, "val"), split(TWICE.sessions[1]!, "test"), split(TWICE.sessions[2]!, "test")],
  } });
  const grid = await screen.findByRole("table", { name: "Checkpoints" });
  const settings = await screen.findByRole("combobox", { name: "Analysis settings" });
  expect((settings as HTMLInputElement).value).toBe("data.split=test");
  expect(await within(grid).findByRole("link", { name: "0.9" })).toBeTruthy();
  expect(within(grid).queryByRole("link", { name: "0.5" })).toBeNull();                  // the val one
});
