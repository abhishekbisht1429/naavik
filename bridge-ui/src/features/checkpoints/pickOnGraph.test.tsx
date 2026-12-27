/** The checkpoint picker shows Home's graph to choose on: the launches and their runs are lit, each run in its
 * state's colour, the files dimmed; a launch clicked is chosen, a run clicked takes its newest checkpoint; the
 * graph's search lights only what matches. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, liveEventStream } from "../../api/testing";
import { fakeGraphRenderer, type Graph, type GraphNode, GraphRenderersContext } from "../../ui/graphs";
import type { Listed } from "../launches/checkpointSelection";
import { withSettings } from "../launches/listedForTests";
import { CheckpointPicker } from "./CheckpointPicker";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const TRAIN = "pretrain-20261129T090000Z-0123456789ab";
const OTHER = "finetune-20261130T090000Z-0123456789ab";
const MISSION_FILE = "campaigns/vit/missions/pretrain.yaml";
const RUNS = ["run/base/000", "run/base/001", "run/base/002"];

const launchDot = (id: string): GraphNode => ({ id: `launch:${id}`, kind: "launch", label: id,
  data: { type: "launch", mission: id, campaign: "vit", state: "done", status: "submitted", source_missions: [] } as unknown as GraphNode["data"] });
const runDot = (launch: string, name: string, state: string): GraphNode => ({ id: `experiment:${launch}/${name}`, kind: "experiment", label: name,
  data: { type: "experiment", launch, campaign: "vit", name, values: "", state } });
const GRAPH: Graph = {
  kinds: ["mission", "launch", "experiment"], relations: ["launched_from", "experiment_of"], problems: [],
  nodes: [
    { id: `file:${MISSION_FILE}`, kind: "mission", label: MISSION_FILE, data: { type: "file", path: MISSION_FILE, kind: "mission", problem: null,
      session_type: null, modified: null, runs_session_types: null, declared_name: null, campaign: "vit", shared: false, subfolder: "" } },
    launchDot(TRAIN), launchDot(OTHER),
    runDot(TRAIN, RUNS[0]!, "done"), runDot(TRAIN, RUNS[1]!, "failed (exit 1)"), runDot(TRAIN, RUNS[2]!, "pending"),
    runDot(OTHER, "run/base/000", "done"),
  ],
  edges: [
    { source: `launch:${TRAIN}`, target: `file:${MISSION_FILE}`, relation: "launched_from" },
    { source: `launch:${OTHER}`, target: `file:${MISSION_FILE}`, relation: "launched_from" },
    ...RUNS.map((name) => ({ source: `experiment:${TRAIN}/${name}`, target: `launch:${TRAIN}`, relation: "experiment_of" })),
    { source: `experiment:${OTHER}/run/base/000`, target: `launch:${OTHER}`, relation: "experiment_of" },
  ],
};

/** `TRAIN`'s runs: the first two with a checkpoint at 100 and 200, the third (still waiting) with none. */
const LISTED: Listed = {
  warnings: [], mission: TRAIN, where: "here",
  experiments: RUNS.map((experiment, index) => withSettings({
    experiment, variant: [{ address: { path: ["session_config", "rng_seed"] }, value: index }],
    checkpoints: index === 2 ? [] : [100, 200].map((iteration) => ({
      path: `/runs/${experiment}/checkpoint_${iteration}.pt`, iteration, total_iterations: 200, created_at: null })),
  })),
};

const listedLaunch = (id: string) => ({ mission: id, campaign: null, source_missions: [], trained_from: [], host: { transport: "ssh", name: "cluster" } });

/** The picker open over a bridge that answers the graph, the launches and `TRAIN`'s checkpoints: its drawing to
 * click dots of, and what it was given to take. */
async function openPicker(several = false) {
  const graphs = fakeGraphRenderer();
  const onPick = vi.fn();
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/launch-states/events") return liveEventStream().response;
    return ({
      "/api/v1/meta": json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" }),
      "/api/v1/graphs/file-and-launch": json(GRAPH),
      "/api/v1/missions": json({ warnings: [], items: [listedLaunch(OTHER), listedLaunch(TRAIN)], next_cursor: null, unreachable_hosts: [] }),
      [`/api/v1/missions/${TRAIN}/checkpoints`]: json(LISTED),
    })[url.pathname];
  });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <GraphRenderersContext.Provider value={graphs.load}>
            <CheckpointPicker several={several} onPick={onPick} onClose={vi.fn()} />
          </GraphRenderersContext.Provider>
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  await waitFor(() => expect(graphs.drawings.length).toBeGreaterThan(0));
  const dialog = await screen.findByRole("dialog");
  const click = (id: string) => act(() => graphs.drawings[0]!.select(id));
  const dot = (id: string) => graphs.drawings[0]!.scenes.at(-1)!.dots.find((each) => each.id === id);
  const checked = async (run: string, iteration: number) =>
    (await within(dialog).findByRole("checkbox", { name: `Select ${run} at ${iteration}` })).getAttribute("aria-checked");
  return { dialog, click, dot, checked, onPick };
}

test("the launches and their runs are lit and the files dimmed; a launch clicked is chosen, its runs to pick from", async () => {
  const { dialog, click, dot, checked } = await openPicker();
  expect(dot(`file:${MISSION_FILE}`)!.dimmed).toBe(true);
  for (const id of [`launch:${TRAIN}`, `experiment:${TRAIN}/${RUNS[0]}`, `experiment:${TRAIN}/${RUNS[1]}`]) expect(dot(id)!.dimmed).toBe(false);

  click(`launch:${TRAIN}`);
  expect(await checked(RUNS[0]!, 200)).toBe("false");               // its tree, nothing picked yet
  expect((within(dialog).getByRole("combobox", { name: "Launch" }) as HTMLInputElement).value).toMatch(/· pretrain \(on cluster\)/);
});

test("a run clicked takes its newest checkpoint and is ringed; a file clicked takes nothing and says why", async () => {
  const { dialog, click, dot, checked, onPick } = await openPicker();
  click(`experiment:${TRAIN}/${RUNS[1]}`);                            // the failed run, straight from the graph
  await waitFor(async () => expect(await checked(RUNS[1]!, 200)).toBe("true"));
  await waitFor(() => expect(dot(`experiment:${TRAIN}/${RUNS[1]}`)!.picked).toBe(true));

  click(`file:${MISSION_FILE}`);
  expect(within(dialog).getByRole("status").textContent).toMatch(/pretrain\.yaml \(mission\) holds no checkpoint: pick a launch or one of its runs/);
  expect(await checked(RUNS[1]!, 200)).toBe("true");                 // what was picked stays

  fireEvent.click(within(dialog).getByRole("button", { name: "Use this checkpoint" }));
  expect(onPick).toHaveBeenCalledWith([{ launch: TRAIN, experiment: RUNS[1], iteration: 200 }]);
});

test("several runs are picked by their dots, one taken out by a second click; a run with no checkpoint is said", async () => {
  const { dialog, click, dot, checked, onPick } = await openPicker(true);
  click(`experiment:${TRAIN}/${RUNS[0]}`);
  await waitFor(async () => expect(await checked(RUNS[0]!, 200)).toBe("true"));
  click(`experiment:${TRAIN}/${RUNS[1]}`);
  await waitFor(async () => expect(await checked(RUNS[1]!, 200)).toBe("true"));
  expect(await checked(RUNS[0]!, 200)).toBe("true");

  click(`experiment:${TRAIN}/${RUNS[2]}`);                            // still waiting: it saved nothing
  await waitFor(() => expect(within(dialog).getByRole("status").textContent).toMatch(/run\/base\/002: no complete checkpoint yet/));

  click(`experiment:${TRAIN}/${RUNS[0]}`);                            // again: taken out
  await waitFor(async () => expect(await checked(RUNS[0]!, 200)).toBe("false"));
  await waitFor(() => expect(dot(`experiment:${TRAIN}/${RUNS[0]}`)!.picked).toBeUndefined());
  fireEvent.click(within(dialog).getByRole("button", { name: "Use this checkpoint" }));
  expect(onPick).toHaveBeenCalledWith([{ launch: TRAIN, experiment: RUNS[1], iteration: 200 }]);
});

test("the graph's search lights only the dots that match", async () => {
  const { dialog, dot } = await openPicker();
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Search the graph" }), { target: { value: "finetune" } });
  await waitFor(() => expect(dot(`launch:${OTHER}`)!.lit).toBe(true));
  expect(dot(`launch:${OTHER}`)!.dimmed).toBe(false);
  expect(dot(`launch:${TRAIN}`)!.dimmed).toBe(true);
  expect(dot(`experiment:${TRAIN}/${RUNS[0]}`)!.dimmed).toBe(true);
});
