/** A mission is called by its name (its file's `name`), not its file's,
 * wherever it is named as a mission: the trail, Home and every map, the side
 * panel, and the search; a file that gives no name is called by its file's. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { routeTree } from "../../app/router";
import { drawnGraph, firstReading, type Graph, type GraphNode } from "../../ui/graphs";
import { HomeSidePanel } from "./HomeSidePanel";
import { homeGraphStyle, mapStyle, says } from "./homeGraphStyle";
import { NOT_READ, waitsForGraph } from "./places";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const NAMED = "campaigns/vit/missions/main_config_dct_region_loss.yaml";
const PLAIN = "campaigns/vit/missions/sweep.yaml";
const SESSION = "campaigns/vit/sessions/main_config_dct_region_loss.yaml";

function file(path: string, kind: string, declared: string | null = null): GraphNode {
  return { id: `file:${path}`, kind, label: path, data: {
    type: "file", path, kind, problem: null, session_type: kind === "session" ? "training" : null, modified: null,
    runs_session_types: null, declared_name: declared, campaign: "vit", shared: false, subfolder: "" } };
}

const GRAPH: Graph = {
  kinds: ["session", "mission"], relations: ["runs"], problems: [],
  nodes: [file(NAMED, "mission", "pretraining_using_dct_loss"), file(PLAIN, "mission"), file(SESSION, "session")],
  edges: [
    { source: `file:${NAMED}`, target: `file:${SESSION}`, relation: "runs" },
    { source: `file:${PLAIN}`, target: `file:${SESSION}`, relation: "runs" },
  ],
};
const node = (path: string) => GRAPH.nodes.find((each) => each.id === `file:${path}`)!;

function withBridge(element: ReactElement | null, path = "/") {
  const bridge = fakeBridge((url) => ({
    "/api/v1/meta": json({ naavik_version: "0.9", api_version: 1, repository: "/r" }),
    "/api/v1/campaigns": json([{ name: "vit", description: "", folder: "campaigns/vit", problem: null, sessions: [], missions: [], shared_components: [] }]),
    "/api/v1/graphs/file-and-launch": json(GRAPH),
  })[url.pathname] ?? json({ items: [], files: [], references: [], problems: [], sessions: [], missions: [], shared_components: [],
    other_files: [], in_no_campaign: [], warnings: [], next_cursor: null }));
  const router = element
    ? createRouter({ routeTree: createRootRoute({ component: () => element }), history: createMemoryHistory({ initialEntries: ["/"] }) })
    : createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

const trail = () => [...screen.getByRole("navigation", { name: "Trail" }).querySelectorAll("a, [aria-current]")]
  .map((item) => item.textContent);

test("the trail names a mission's page by its mission's name, and by its file's when it gives none", async () => {
  withBridge(null, `/missions/${NAMED}`);
  await waitFor(() => expect(trail()).toContain("Mission pretraining_using_dct_loss"));
  expect(trail()).not.toContain("Mission main_config_dct_region_loss");
  cleanup();
  withBridge(null, `/missions/${PLAIN}`);
  await waitFor(() => expect(trail()).toContain("Mission sweep"));
});

test("a name read from the graph waits for it; one that is not, does not", () => {
  expect(waitsForGraph((places) => places.nameOf(NAMED))).toBe(true);
  expect(waitsForGraph((places) => places.campaignOf(NAMED))).toBe(true);
  expect(waitsForGraph(() => "Campaigns")).toBe(false);
  expect(NOT_READ.nameOf(NAMED)).toBeUndefined();
});

test("Home and the maps write a mission's name beside its dot, its path on hover; a session keeps its file's name", () => {
  const style = mapStyle(GRAPH);
  expect(style.name(node(NAMED))).toBe("pretraining_using_dct_loss");
  expect(style.name(node(PLAIN))).toBe("sweep.yaml");
  expect(style.name(node(SESSION))).toBe("main_config_dct_region_loss.yaml");
  expect(says(node(NAMED)).slice(0, 2)).toEqual([NAMED, "named pretraining_using_dct_loss"]);
  expect(says(node(PLAIN))[1]).not.toMatch(/^named /);
});

test("the search finds a mission by its name as well as by its path", () => {
  const style = mapStyle(GRAPH);
  const lit = (search: string) => drawnGraph(GRAPH, style, { ...firstReading(style), search }).scene.dots
    .filter((dot) => dot.lit).map((dot) => dot.id);
  expect(lit("dct_loss")).toEqual([`file:${NAMED}`]);
  expect(lit("dct_region")).toEqual([`file:${NAMED}`, `file:${SESSION}`]);
});

test("the side panel titles a mission by its name, gives its path, and lists it by its name over its path", async () => {
  withBridge(<HomeSidePanel graph={GRAPH} node={node(NAMED)} actions={{ close: vi.fn(), select: vi.fn() }} />);
  expect(await screen.findByRole("heading", { name: "pretraining_using_dct_loss" })).toBeTruthy();
  expect(screen.getByText(NAMED)).toBeTruthy();
  cleanup();
  withBridge(<HomeSidePanel graph={GRAPH} node={node(SESSION)} actions={{ close: vi.fn(), select: vi.fn() }} />);
  const row = await screen.findByRole("button", { name: NAMED });
  expect(within(row).getByText("pretraining_using_dct_loss")).toBeTruthy();
  expect(within(row).getByText(NAMED)).toBeTruthy();
  expect(within(screen.getByRole("button", { name: PLAIN })).getByText("sweep.yaml")).toBeTruthy();
});

/** A launch made from `file` (null: none recorded), at `created`. */
function launched(id: string, created: string, file: string | null, now: string | null = file): GraphNode {
  return { id: `launch:${id}`, kind: "launch", label: id, data: {
    type: "launch", mission: id, created, host: null, launched_with_host: null, batch_dir: null, description: null,
    experiment_count: 1, status: "submitted", error: null, origin: "local", submitted_from: null, now: null, state: "completed",
    active: false, experiment_states: null, problem: null, launch_notice: null, attempts: [], campaign: "vit",
    source_missions: [], observed_at: null, state_is_final: true, launched_file: file, file_now: now, mission_file_version: null, number: null, version_number: null,
    one_session_file: null, kind: null, session_values: null, trained_from: [] } };
}

test("a mission's ring is called by its mission's name, as its dot is, not by its file's", () => {
  const launch = launched("old_name-20261207T055700Z-0123456789ab", "2026-12-07T05:57:00Z", NAMED);
  const graph = { ...GRAPH, nodes: [...GRAPH.nodes, launch] };
  const { groupings, name } = homeGraphStyle(graph);
  for (const each of [node(NAMED), launch]) {
    expect(groupings!.mission!(each).map((step) => step.name)).toEqual(["pretraining_using_dct_loss"]);
  }
  expect(name(node(NAMED))).toBe("pretraining_using_dct_loss");
  expect(groupings!.mission!(node(PLAIN)).map((step) => step.name)).toEqual(["sweep"]);
});

test("the ring of a mission whose file is gone is called by the name its newest launch recorded", () => {
  const GONE = "campaigns/vit/missions/main_config_dct_region_loss_2.yaml";
  const older = launched("dct_first_try-20261201T080000Z-0123456789ab", "2026-12-01T08:00:00Z", GONE, null);
  const newer = launched("dct_second_try-20261205T080000Z-0123456789ab", "2026-12-05T08:00:00Z", GONE, null);
  for (const nodes of [[newer, older], [older, newer]]) {
    const { groupings } = homeGraphStyle({ ...GRAPH, nodes: [...GRAPH.nodes, ...nodes] });
    expect([older, newer].map((each) => groupings!.mission!(each)[0]!.name)).toEqual(["dct_second_try", "dct_second_try"]);
  }
});

test("a launch's page leads back to its mission by its mission's name", async () => {
  const ID = "old_name-20261207T055700Z-0123456789ab";
  const mission = { ...launched(ID, "2026-12-07T05:57:00Z", NAMED).data, type: undefined };
  const empty = () => new Response(new ReadableStream({ start: () => undefined }), { headers: { "content-type": "text/event-stream" } });
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (url.pathname === `/api/v1/missions/${ID}`) {
      return json({ warnings: [], mission, host: { transport: "local", name: "here" }, problem: null, experiments: [], steps: [],
        setup_stages: {}, setup_releases: {} });
    }
    if (url.pathname === "/api/v1/mission-files") return json({ items: [NAMED, PLAIN], generated_mission_files: [], warnings: [] });
    if (url.pathname === "/api/v1/config-graph") {
      return json({ files: GRAPH.nodes.map((each) => ({ ...each.data, type: undefined })), references: [], problems: [] });
    }
    if (url.pathname.endsWith("/events") || url.pathname.endsWith("/output")) return empty();
    return json({ warnings: [], items: [] });
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/launches/${ID}`] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  expect(await screen.findByRole("link", { name: /Back to mission pretraining_using_dct_loss/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Back to mission main_config_dct_region_loss/ })).toBeNull();
});
