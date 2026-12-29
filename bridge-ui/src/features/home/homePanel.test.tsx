import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import type { Graph, GraphNode } from "../../ui/graphs";
import { HomeSidePanel } from "./HomeSidePanel";

afterEach(cleanup);

function file(path: string, kind: string, more: { campaign?: string | null; shared?: boolean; problem?: string | null } = {}): GraphNode {
  return {
    id: `file:${path}`, kind, label: path,
    data: { type: "file", path, kind, problem: more.problem ?? null, session_type: kind === "session" ? "training" : null, modified: null,
      runs_session_types: null, declared_name: null, campaign: more.campaign ?? null, shared: more.shared ?? false, subfolder: "" },
  };
}

function launch(id: string, state: string): GraphNode {
  return {
    id: `launch:${id}`, kind: "launch", label: id,
    data: {
      type: "launch", mission: id, created: null, host: null, launched_with_host: "gpu-box", batch_dir: null, description: null,
      experiment_count: 1, status: "submitted", error: null, origin: "local", submitted_from: null, now: null, state,
      active: state === "running", experiment_states: null, problem: null, launch_notice: null, attempts: [], campaign: "vit",
      source_missions: [], observed_at: null, state_is_final: false, launched_file: null, file_now: null, mission_file_version: null, number: null, version_number: null,
      one_session_file: null, kind: null, session_values: null, trained_from: [],
    },
  };
}

const GRAPH: Graph = {
  kinds: ["session", "fragment", "mission", "launch", "missing_launch"], relations: ["runs", "includes", "launched_from", "analyses"],
  nodes: [
    file("campaigns/vit/missions/sweep.yaml", "mission", { campaign: "vit" }),
    file("sessions/small.yaml", "session", { problem: "no such component: Adam" }),
    file("shared-components/optimizer.yaml", "fragment", { shared: true }),
    launch("sweep-1", "running"),
    { id: "launch:train-0", kind: "missing_launch", label: "train-0", data: null },
  ],
  edges: [
    { source: "file:campaigns/vit/missions/sweep.yaml", target: "file:sessions/small.yaml", relation: "runs" },
    { source: "file:sessions/small.yaml", target: "file:shared-components/optimizer.yaml", relation: "includes" },
    { source: "launch:sweep-1", target: "file:campaigns/vit/missions/sweep.yaml", relation: "launched_from" },
    { source: "launch:sweep-1", target: "launch:train-0", relation: "analyses" },
  ],
  problems: [],
};

const node = (id: string) => GRAPH.nodes.find((each) => each.id === id)!;

function renderPanel(id: string) {
  const actions = { close: vi.fn(), select: vi.fn() };
  const bridge = fakeBridge((url) => (url.pathname === "/api/v1/meta" ? json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" })
    : undefined));
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <HomeSidePanel graph={GRAPH} node={node(id)} actions={actions} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { actions, router };
}

test("a file's panel says what it is, what it uses and what uses it, and what can be done with it", async () => {
  const { actions } = renderPanel("file:sessions/small.yaml");
  expect(await screen.findByText("sessions/small.yaml")).toBeTruthy();
  expect(screen.getByText("no such component: Adam")).toBeTruthy();
  expect(screen.getByText("none")).toBeTruthy();                                            // in no campaign
  for (const name of ["Open", "Rename", "Delete", "Pin sessions/small.yaml"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Move into a campaign" }).getAttribute("href")).toBe("/campaigns");

  fireEvent.click(screen.getByRole("button", { name: "shared-components/optimizer.yaml" }));
  expect(actions.select).toHaveBeenCalledWith("file:shared-components/optimizer.yaml");
  fireEvent.click(screen.getByRole("button", { name: "campaigns/vit/missions/sweep.yaml" }));
  expect(actions.select).toHaveBeenCalledWith("file:campaigns/vit/missions/sweep.yaml");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(actions.close).toHaveBeenCalled();
});

test("a mission's panel lists its launches; a shared file is in every campaign, never moved into one", async () => {
  renderPanel("file:campaigns/vit/missions/sweep.yaml");
  const launches = (await screen.findByText("Launches")).parentElement!;
  expect(within(launches).getByRole("button", { name: "sweep-1" })).toBeTruthy();
  cleanup();
  renderPanel("file:shared-components/optimizer.yaml");
  expect(await screen.findByText("shared by every campaign")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Move into a campaign" })).toBeNull();
});

test("a launch's panel says how it stands, its file and what it analyses; it is not deleted while it runs", async () => {
  const { router } = renderPanel("launch:sweep-1");
  expect(await screen.findByText("running")).toBeTruthy();
  expect(screen.getByText("on gpu-box")).toBeTruthy();
  expect(within(screen.getByText("Launched from").parentElement!).getByRole("button", { name: "campaigns/vit/missions/sweep.yaml" })).toBeTruthy();
  expect(within(screen.getByText("Runs after or analyses").parentElement!).getByRole("button", { name: "train-0" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Delete" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/launches/sweep-1"));
});

test("a launch whose receipt is not here says so, with nothing to do", async () => {
  renderPanel("launch:train-0");
  expect(await screen.findByText(/Its receipt is not on this machine/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
});
