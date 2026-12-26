/** Home in the control room: a page opened from its graph (a double-click on a dot, or the side panel's Open) is in a
 * tab of its own, shown, and Home stays in its tab. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider } from "../api/hooks";
import { fakeBridge, json } from "../api/testing";
import { fakeGraphRenderer, type Graph, type GraphNode, GraphRenderersContext } from "../ui/graphs";
import { routeTree } from "./router";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const SWEEP = "campaigns/vit/missions/sweep.yaml";
const SMALL = "campaigns/vit/sessions/small.yaml";
const LAUNCH = "sweep-20261207T055700Z-0123456789ab";

const file = (path: string, kind: string): GraphNode => ({ id: `file:${path}`, kind, label: path, data: { type: "file", path, kind, problem: null,
  session_type: null, modified: null, runs_session_types: null, declared_name: null, campaign: "vit", shared: false, subfolder: "" } });
const experiment = (name: string, state: string): GraphNode => ({ id: `experiment:${LAUNCH}/${name}`, kind: "experiment", label: name,
  data: { type: "experiment", launch: LAUNCH, campaign: "vit", name, values: "", state } });
const GRAPH: Graph = {
  kinds: ["mission", "session", "launch", "experiment"], relations: ["runs", "launched_from", "experiment_of"], problems: [],
  nodes: [file(SWEEP, "mission"), file(SMALL, "session"),
    { id: `launch:${LAUNCH}`, kind: "launch", label: LAUNCH, data: { type: "launch", mission: LAUNCH, campaign: "vit", state: "running",
      status: "submitted", source_missions: [] } as unknown as GraphNode["data"] },
    experiment("j/a/000", "done"), experiment("j/a/001", "failed (exit 1)")],
  edges: [
    { source: `file:${SWEEP}`, target: `file:${SMALL}`, relation: "runs" },
    { source: `launch:${LAUNCH}`, target: `file:${SWEEP}`, relation: "launched_from" },
    { source: `experiment:${LAUNCH}/j/a/000`, target: `launch:${LAUNCH}`, relation: "experiment_of" },
    { source: `experiment:${LAUNCH}/j/a/001`, target: `launch:${LAUNCH}`, relation: "experiment_of" },
  ],
};

function renderAt(path: string) {
  const graphs = fakeGraphRenderer();
  const bridge = fakeBridge((url) => ({
    "/api/v1/meta": json({ naavik_version: "0.9", api_version: 1, repository: "/r" }),
    "/api/v1/campaigns": json([{ name: "vit", description: "", folder: "campaigns/vit", problem: null, sessions: [], missions: [], shared_components: [] }]),
    "/api/v1/graphs/file-and-launch": json(GRAPH),
  })[url.pathname] ?? json({ items: [], files: [], references: [], problems: [], sessions: [], missions: [], shared_components: [], other_files: [],
    in_no_campaign: [], warnings: [], next_cursor: null }));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <GraphRenderersContext.Provider value={graphs.load}><RouterProvider router={router} /></GraphRenderersContext.Provider>
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, bridge, graphs };
}

const strip = () => within(screen.getByRole("tablist", { name: "Pages" }));
const titles = () => strip().getAllByRole("tab").map((tab) => tab.textContent ?? "");
const shown = () => strip().getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent ?? "";

test("a dot double-clicked on Home opens its page in a tab of its own, and Home stays in its tab", async () => {
  const { graphs } = renderAt("/");
  await waitFor(() => expect(graphs.drawings.length).toBeGreaterThan(0));
  expect(titles()).toHaveLength(1);
  act(() => graphs.drawings[0]!.open(`file:${SWEEP}`));
  await waitFor(() => expect(titles()).toHaveLength(2));
  expect(titles()[0]).toMatch(/Home/);
  expect(shown()).toMatch(/sweep/);
});

test("a mission double-clicked on Home is zoomed into first (its ring), then its page opens", async () => {
  const { graphs } = renderAt("/");
  await waitFor(() => expect(graphs.drawings.length).toBeGreaterThan(0));

  act(() => graphs.drawings[0]!.open(`file:${SWEEP}`));
  expect(graphs.drawings[0]!.commands).toContain(`focus mission-ring:${SWEEP} []`);
  expect(titles()).toHaveLength(1);
  await waitFor(() => expect(titles()).toHaveLength(2));
  expect(shown()).toMatch(/sweep/);
});

test("a session file double-clicked on Home opens at once, nothing zoomed into", async () => {
  const { graphs } = renderAt("/");
  await waitFor(() => expect(graphs.drawings.length).toBeGreaterThan(0));

  act(() => graphs.drawings[0]!.open(`file:${SMALL}`));
  await waitFor(() => expect(titles()).toHaveLength(2));
  expect(graphs.drawings[0]!.commands.filter((command) => command.startsWith("focus"))).toEqual([]);
});

test("the side panel's Open on Home opens the page in a tab of its own", async () => {
  const { graphs } = renderAt("/");
  await waitFor(() => expect(graphs.drawings.length).toBeGreaterThan(0));
  act(() => graphs.drawings[0]!.select(`file:${SMALL}`));
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  await waitFor(() => expect(titles()).toHaveLength(2));
  expect(titles()[0]).toMatch(/Home/);
  expect(shown()).toMatch(/small/);
});
