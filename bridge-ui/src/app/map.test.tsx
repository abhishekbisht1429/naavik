/** The map of the page showing, in the control room: projected from its button, about that page's dot, and gone
 * about in by its dots. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider } from "../api/hooks";
import { fakeBridge, json } from "../api/testing";
import { fakeGraphRenderer, type Graph, GRAPH_SETTINGS_KEY, type GraphNode, GraphRenderersContext } from "../ui/graphs";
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

const button = () => screen.findByRole("button", { name: "Map" });
const map = () => within(screen.getByRole("region", { name: "Map" }));
const tabs = () => within(screen.getByRole("tablist", { name: "Pages" })).getAllByRole("tab").map((tab) => tab.textContent);
const marked = (graphs: ReturnType<typeof fakeGraphRenderer>, mark: string) =>
  graphs.drawings.at(-1)!.scenes.at(-1)!.dots.filter((dot) => dot.mark === mark).map((dot) => dot.id);

test("the map is read and drawn once opened: the page's dot in the middle, what is joined to it round it, launches named by when they were made",
  async () => {
    const { bridge, graphs } = renderAt(`/hosts`);
    const asked = () => bridge.asked.some((url) => url.pathname === "/api/v1/graphs/file-and-launch");
    await button();
    expect(asked()).toBe(false);
    cleanup();
    localStorage.clear();

    const launch = renderAt(`/launches/${LAUNCH}`);
    fireEvent.click(await button());
    await waitFor(() => expect(launch.graphs.drawings).toHaveLength(1));
    const drawing = launch.graphs.drawings[0]!;
    expect(drawing.commands).toEqual([`focus launch:${LAUNCH} [file:${SWEEP}, experiment:${LAUNCH}/j/a/000, experiment:${LAUNCH}/j/a/001]`]);
    expect(drawing.start.settled).toBe(true);
    const dots = new Map(drawing.scenes.at(-1)!.dots.map((dot) => [dot.id, dot]));
    expect(dots.size).toBe(GRAPH.nodes.length);                                              // the whole graph, launches and experiments too
    expect([dots.get(`launch:${LAUNCH}`)!.mark, dots.get(`launch:${LAUNCH}`)!.name.startsWith("Launch 12-")]).toEqual(["here", true]);
    expect(dots.get(`experiment:${LAUNCH}/j/a/000`)!.tier!).toBeGreaterThan(dots.get(`file:${SMALL}`)!.tier!);
    expect(graphs.drawings).toHaveLength(0);
  });

test("a click on a dot opens its page in the tab, the map going there at its zoom; with Ctrl held in a tab of its own", async () => {
  const { router, graphs } = renderAt(`/missions/${SWEEP}`);
  fireEvent.click(await button());
  await waitFor(() => expect(graphs.drawings).toHaveLength(1));
  const drawing = graphs.drawings[0]!;
  act(() => drawing.select(`launch:${LAUNCH}`));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/launches/${LAUNCH}`));
  expect(tabs()).toHaveLength(1);
  await waitFor(() => expect(drawing.commands.at(-1)).toBe(
    `focus launch:${LAUNCH} [file:${SWEEP}, experiment:${LAUNCH}/j/a/000, experiment:${LAUNCH}/j/a/001] at its zoom`));
  expect([marked(graphs, "here"), marked(graphs, "visited")]).toEqual([[`launch:${LAUNCH}`], [`file:${SWEEP}`]]);

  act(() => drawing.select(`experiment:${LAUNCH}/j/a/001`, true));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/launches/${LAUNCH}/experiments/j/a/001`));
  expect(tabs()).toHaveLength(2);
  expect(graphs.drawings).toHaveLength(1);                                                   // open all along
});

test("a state lights its dots and dims the rest; closed and opened again the map has forgotten it, its dots where they were", async () => {
  const { graphs } = renderAt(`/launches/${LAUNCH}`);
  fireEvent.click(await button());
  await waitFor(() => expect(graphs.drawings).toHaveLength(1));
  const states = within(map().getByRole("group", { name: "States" }));
  expect(states.getAllByRole("button").map((each) => each.textContent)).toEqual(["Running · 1", "Failed · 1", "Done · 1"]);
  fireEvent.click(states.getByRole("button", { name: "Failed" }));
  const lit = () => graphs.drawings.at(-1)!.scenes.at(-1)!.dots.filter((dot) => !dot.dimmed).map((dot) => dot.id);
  await waitFor(() => expect(lit()).toEqual([`launch:${LAUNCH}`, `experiment:${LAUNCH}/j/a/001`]));

  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("region", { name: "Map" })).toBeNull());
  fireEvent.click(await button());
  await waitFor(() => expect(graphs.drawings).toHaveLength(2));
  expect(lit()).toHaveLength(GRAPH.nodes.length);
  expect([...graphs.drawings[1]!.start.places!.keys()].sort()).toEqual(GRAPH.nodes.map((node) => node.id).sort());
});

test("the map hides what Home's View hides: an experiment in a state hidden goes, the rest stay", async () => {
  localStorage.setItem(`${GRAPH_SETTINGS_KEY}.home`, JSON.stringify({ hiddenStates: ["Failed"] }));
  const { graphs } = renderAt(`/missions/${SWEEP}`);
  fireEvent.click(await button());
  await waitFor(() => expect(graphs.drawings).toHaveLength(1));
  const ids = () => graphs.drawings.at(-1)!.scenes.at(-1)!.dots.map((dot) => dot.id);
  await waitFor(() => expect(ids()).toEqual(expect.arrayContaining([`file:${SWEEP}`, `file:${SMALL}`, `launch:${LAUNCH}`, `experiment:${LAUNCH}/j/a/000`])));
  expect(ids()).not.toContain(`experiment:${LAUNCH}/j/a/001`);
  expect(within(map().getByRole("group", { name: "States" })).queryByRole("button", { name: "Failed" })).toBeNull();
  localStorage.clear();
});

test("Escape closes the map while a button's tooltip is open too", async () => {
  const { graphs } = renderAt(`/launches/${LAUNCH}`);
  fireEvent.click(await button());
  await waitFor(() => expect(graphs.drawings).toHaveLength(1));
  const larger = map().getByRole("button", { name: "Larger map" });
  fireEvent.mouseEnter(larger);
  await screen.findByRole("tooltip");
  fireEvent.keyDown(larger, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("region", { name: "Map" })).toBeNull());
});

test("a page that is no dot shows the launch it is of, a campaign its ring, another the last dot been at; Home has no map", async () => {
  const run = renderAt(`/launches/${LAUNCH}/runs/r1`);
  fireEvent.click(await button());
  await waitFor(() => expect(marked(run.graphs, "here")).toEqual([`launch:${LAUNCH}`]));
  cleanup();
  localStorage.clear();

  const campaign = renderAt("/campaigns/vit");
  fireEvent.click(await button());
  await waitFor(() => expect(campaign.graphs.drawings[0]!.commands).toEqual(["focus campaign:vit []"]));
  expect(campaign.graphs.drawings[0]!.scenes.at(-1)!.rings.filter((ring) => ring.mark === "here").map((ring) => ring.id)).toEqual(["campaign:vit"]);
  cleanup();
  localStorage.clear();

  localStorage.setItem("naavik.page-tabs.v1", JSON.stringify({ tabs: [{ id: "1", href: "/hosts", trail: { pages: [`/missions/${SWEEP}`, "/hosts"], at: 1 } }],
    active: "1" }));
  const hosts = renderAt("/hosts");
  fireEvent.click(await button());
  await waitFor(() => expect(marked(hosts.graphs, "here")).toEqual([`file:${SWEEP}`]));
  cleanup();
  localStorage.clear();

  renderAt("/");
  await screen.findByRole("heading", { name: "Home" });
  expect(screen.queryByRole("button", { name: "Map" })).toBeNull();
});

test("the larger map has the search and every filter, and closes on the page opened from it", async () => {
  const { router, graphs } = renderAt(`/launches/${LAUNCH}`);
  fireEvent.click(await button());
  fireEvent.click(await screen.findByRole("button", { name: "Larger map" }));
  const large = within(await screen.findByRole("dialog", { name: "Map" }));
  expect(large.getByLabelText("Search the graph")).toBeTruthy();
  expect(large.getByRole("group", { name: "States" })).toBeTruthy();
  await waitFor(() => expect(graphs.drawings).toHaveLength(2));
  act(() => graphs.drawings[1]!.open(`file:${SWEEP}`));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/missions/${SWEEP}`));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Map" })).toBeNull());
  expect(screen.getByRole("region", { name: "Map" })).toBeTruthy();
});
