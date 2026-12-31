/** A tree of runs with their scores: a column at each row's end, the best said to be, a closed branch its best run's;
 * what they are scored by is chosen over the tree, and is the choice of their mission's page. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { rememberedBefore } from "../../ui/kept";
import type { Overview } from "../comparisons/overview/overview";
import { overviewAnswer } from "../comparisons/overview/overviewTesting";
import type { Listed } from "./checkpointSelection";
import { runsOfListing } from "./experimentTree";
import { withSettings } from "./listedForTests";
import { RunsTree } from "./RunsTree";

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.useRealTimers(); });

const LAUNCH = "sweep-20261201T090000Z-00000000000a";
const FILE = "campaigns/a/missions/sweep.yaml";
const ACCURACY = "validation/accuracy";
const LOSS = "validation/loss";
const LR = { component: "optimizer", path: ["optimizer", "kwargs", "lr"] };

/** Two learning rates, two seeds each. */
const listed: Listed = {
  warnings: [], mission: LAUNCH, where: "here",
  experiments: [0, 1, 2, 3].map((at) => withSettings({
    experiment: `cpu/sweep/00${at}`,
    variant: [{ address: LR, value: at < 2 ? 0.01 : 0.1 }, { address: { path: ["session_config", "rng_seed"] }, value: at % 2 }],
    checkpoints: [{ path: `/p/${at}`, iteration: 100, total_iterations: 100, created_at: null }],
  })),
};

type Run = { value: number | null; state?: string };
function overview(runs: Run[], { tag = ACCURACY, higher = true, here = true }: { tag?: string; higher?: boolean; here?: boolean } = {}): Overview {
  const base = overviewAnswer();
  return {
    ...base, file: null, targets: [`launch:${LAUNCH}`], tags: here ? [ACCURACY, LOSS] : [], lower_is_better: [LOSS], analyses: [], analysis_entries: [],
    outcome: here ? { ...base.outcome!, tag, higher_is_better: higher } : null,
    launches: [{ ...base.launches[0]!, launch: LAUNCH, file: FILE, here }],
    experiments: runs.map(({ value, state = "finished" }, at) => ({
      ...base.experiments[0]!, experiment: `experiment:${LAUNCH}/cpu/sweep/00${at}`, launch: LAUNCH, name: `cpu/sweep/00${at}`, state, value,
    })),
  };
}

const SCORED = [{ value: 0.5 }, { value: 0.61 }, { value: 0.7 }, { value: 0.82 }];

function show(answer: (query: URLSearchParams) => Response, scored = true) {
  const asked: URLSearchParams[] = [];
  const bridge = fakeBridge((url) => {
    if (url.pathname !== "/api/v1/missions/overview") return undefined;
    asked.push(url.searchParams);
    return answer(url.searchParams);
  });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RunsTree runs={runsOfListing(listed)} scored={scored} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return asked;
}
const run = (at: number) => screen.getByRole("treeitem", { name: new RegExp(`cpu/sweep/00${at}`) }).getAttribute("aria-label");

test("each run's score is at the end of its row, the best one said to be; a closed branch has its best run's", async () => {
  show(() => json(overview(SCORED)));
  await waitFor(() => expect(run(3)).toContain("score 0.820, the best"));
  expect(run(0)).toMatch(/score 0\.500$/);
  expect(screen.getByText("score")).toBeTruthy();
  expect(screen.getAllByText("★ best")).toHaveLength(1);
  fireEvent.click(screen.getByRole("treeitem", { name: /^lr 0\.01/ }));
  expect(screen.getByRole("treeitem", { name: /^lr 0\.01/ }).getAttribute("aria-label")).toContain("best score 0.610");
  expect(screen.getByText("0.610")).toBeTruthy();
});

test("lower may be better; a run still going has its score so far, and is not the best while one finished", async () => {
  show(() => json(overview([{ value: 0.5 }, { value: 0.3 }, { value: 0.1, state: "running" }, { value: null, state: "queued" }], { tag: LOSS, higher: false })));
  await waitFor(() => expect(run(1)).toContain("score 0.300, the best"));
  expect(run(2)).toMatch(/score 0\.100 so far$/);
  expect(run(3)).not.toContain("score");
  expect(screen.getByText("no score")).toBeTruthy();
});

test("the outcome is chosen over the tree, asked of the bridge, and kept for its mission file", async () => {
  const asked = show((query) => json(query.get("metric")?.startsWith(LOSS) ? overview(SCORED, { tag: LOSS, higher: false }) : overview(SCORED)));
  fireEvent.click(await screen.findByRole("button", { name: "Outcome" }));
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(LOSS) }));
  await waitFor(() => expect(run(0)).toContain("the best"));
  expect(asked.at(-1)!.get("metric")).toBe(`${LOSS}:min`);
  expect(asked.at(-1)!.getAll("target")).toEqual([`launch:${LAUNCH}`]);
  const kept = Object.entries(localStorage).find(([key]) => key.endsWith(`missionOverview:asked:${FILE}`));
  expect(JSON.parse(kept![1])).toMatchObject({ metric: LOSS, higherIsBetter: false });
});

test("the outcome chosen on the mission's page is the tree's, without the launches that page shows", async () => {
  rememberedBefore(`missionOverview:asked:${FILE}`, { metric: LOSS, higherIsBetter: false, launches: ["another"] });
  const asked = show((query) => json(overview(SCORED, query.get("metric") ? { tag: LOSS, higher: false } : {})));
  await waitFor(() => expect(run(0)).toContain("the best"));
  expect(asked.at(-1)!.get("metric")).toBe(`${LOSS}:min`);
  expect(asked.at(-1)!.getAll("launch")).toEqual([]);
});

test("an outcome chosen that these runs do not have is said, and they are scored without it", async () => {
  rememberedBefore(`missionOverview:asked:${FILE}`, { metric: "gone" });
  show((query) => (query.get("metric") ? json({ detail: "no such metric" }, 404) : json(overview(SCORED))));
  await waitFor(() => expect(run(3)).toContain("the best"));
  expect(await screen.findByText(/cannot be read from these runs/)).toBeTruthy();
});

test("runs whose metrics are on another machine say so, with a way to fetch them", async () => {
  show(() => json(overview([{ value: null }, { value: null }, { value: null }, { value: null }], { here: false })));
  expect(await screen.findAllByText("not here")).toHaveLength(4);
  expect(screen.getByRole("button", { name: "Fetch its metrics" })).toBeTruthy();
});

test("a tree not asked for scores has none, and no outcome to choose", async () => {
  const asked = show(() => json(overview(SCORED)), false);
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(run(3)).not.toContain("score");
  expect(screen.queryByRole("button", { name: "Outcome" })).toBeNull();
});

test("the scores are read again while a run goes on", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let value = 0.5;
  const asked = show(() => json(overview([{ value, state: "running" }, { value: 0.1 }, { value: 0.1 }, { value: 0.1 }])));
  await waitFor(() => expect(run(0)).toContain("score 0.500"));
  value = 0.9;
  await vi.advanceTimersByTimeAsync(31_000);
  await waitFor(() => expect(run(0)).toContain("score 0.900"));
  expect(asked.length).toBeGreaterThan(1);
});
