import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { fakeGraphRenderer, type Graph, type GraphNode, GraphRenderersContext } from "../../ui/graphs";
import { LocalGraphButton } from "./LocalGraph";
import { fileNodeId, launchNodeId } from "./pages";

afterEach(cleanup);

const file = (path: string, kind: string): GraphNode => ({
  id: fileNodeId(path), kind, label: path,
  data: { type: "file", path, kind, problem: null, session_type: null, modified: null, runs_session_types: null, declared_name: null, campaign: "vit", shared: false, subfolder: "" },
});

const GRAPH: Graph = {
  kinds: ["session", "fragment", "mission", "project", "requirements", "other", "missing", "campaign", "launch", "missing_launch"],
  relations: ["includes", "runs", "uses_project", "installs", "launched_from", "runs_after", "analyses"],
  nodes: [
    file("campaigns/vit/missions/sweep.yaml", "mission"),
    file("campaigns/vit/sessions/small.yaml", "session"),
    file("shared-components/optimizer.yaml", "fragment"),
    file("campaigns/vit/missions/other.yaml", "mission"),
    { id: launchNodeId("train-0"), kind: "missing_launch", label: "train-0", data: null },
  ],
  edges: [
    { source: fileNodeId("campaigns/vit/missions/sweep.yaml"), target: fileNodeId("campaigns/vit/sessions/small.yaml"), relation: "runs" },
    { source: fileNodeId("campaigns/vit/sessions/small.yaml"), target: fileNodeId("shared-components/optimizer.yaml"), relation: "includes" },
  ],
  problems: [],
};

function renderButton(around: string) {
  const graphs = fakeGraphRenderer();
  const bridge = fakeBridge((url) => (url.pathname === "/api/v1/graphs/file-and-launch" ? json(GRAPH) : undefined));
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <LocalGraphButton around={around} name="sweep.yaml" /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <GraphRenderersContext.Provider value={graphs.load}>
            <RouterProvider router={router} />
          </GraphRenderersContext.Provider>
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { graphs, router };
}

const shown = (graphs: ReturnType<typeof fakeGraphRenderer>) => graphs.drawings.at(-1)!.scenes.at(-1)!.dots.map((dot) => dot.id);

test("a page's graph button draws what is a step around it, and further on asking", async () => {
  const { graphs } = renderButton(fileNodeId("campaigns/vit/missions/sweep.yaml"));
  fireEvent.click(await screen.findByRole("button", { name: "Graph around it" }));
  const dialog = await screen.findByRole("dialog", { name: "Around sweep.yaml" });
  expect(await within(dialog).findByRole("img", { name: "Around sweep.yaml" })).toBeTruthy();
  await vi.waitFor(() => expect(shown(graphs)).toEqual([fileNodeId("campaigns/vit/missions/sweep.yaml"), fileNodeId("campaigns/vit/sessions/small.yaml")]));
  fireEvent.click(within(dialog).getByText("2 steps"));
  await vi.waitFor(() => expect(shown(graphs)).toContain(fileNodeId("shared-components/optimizer.yaml")));
  expect(shown(graphs)).not.toContain(fileNodeId("campaigns/vit/missions/other.yaml"));
});

test("a dot selected in it opens Home's side panel, and its Open goes to its page", async () => {
  const { graphs, router } = renderButton(fileNodeId("campaigns/vit/missions/sweep.yaml"));
  fireEvent.click(await screen.findByRole("button", { name: "Graph around it" }));
  await vi.waitFor(() => expect(graphs.drawings.length).toBe(1));
  graphs.drawings[0]!.select(fileNodeId("campaigns/vit/sessions/small.yaml"));
  const panel = await screen.findByLabelText("Selected");
  fireEvent.click(within(panel).getByRole("button", { name: "Open" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/sessions/campaigns/vit/sessions/small.yaml"));
});

test("what is not in the graph says so", async () => {
  renderButton(launchNodeId("gone-1"));
  fireEvent.click(await screen.findByRole("button", { name: "Graph around it" }));
  expect(await screen.findByText("It is not in this repository's graph of files and launches.")).toBeTruthy();
});
