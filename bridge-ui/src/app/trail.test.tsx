/** The trail under the page tabs, in the control room: the way a tab came, and where its first page belongs. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider } from "../api/hooks";
import { fakeBridge, json } from "../api/testing";
import { launchedAt } from "../features/launches/launchIds";
import type { Graph, GraphNode } from "../ui/graphs";
import { routeTree } from "./router";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const TRAINING = "sweep-20261207T055700Z-0123456789ab";
const ANALYSIS = "probe-20261208T091000Z-0123456789ab";
const at = (launch: string) => launchedAt(launch)!;

const file = (path: string, campaign: string | null = "vit"): GraphNode => ({ id: `file:${path}`, kind: "mission", label: path,
  data: { type: "file", path, kind: "mission", problem: null, session_type: null, modified: null, runs_session_types: null, declared_name: null, campaign, shared: false, subfolder: "" } });
const launch = (id: string): GraphNode => ({ id: `launch:${id}`, kind: "launch", label: id, data: { type: "launch", mission: id } as GraphNode["data"] });
const SWEEP = "campaigns/vit/missions/sweep.yaml";
const PROBE = "campaigns/vit/missions/probe.yaml";
const GRAPH: Graph = {
  kinds: ["mission", "launch"], relations: ["launched_from", "analyses"], problems: [],
  nodes: [file(SWEEP), file(PROBE), launch(TRAINING), launch(ANALYSIS)],
  edges: [
    { source: `launch:${TRAINING}`, target: `file:${SWEEP}`, relation: "launched_from" },
    { source: `launch:${ANALYSIS}`, target: `file:${PROBE}`, relation: "launched_from" },
    { source: `launch:${ANALYSIS}`, target: `launch:${TRAINING}`, relation: "analyses" },
  ],
};
const CAMPAIGNS = [{ name: "vit", description: "", folder: "campaigns/vit", problem: null, sessions: [], missions: [], shared_components: [] }];

function renderAt(path: string) {
  const bridge = fakeBridge((url) => ({
    "/api/v1/meta": json({ naavik_version: "0.9", api_version: 1, repository: "/r" }),
    "/api/v1/campaigns": json(CAMPAIGNS),
    "/api/v1/graphs/file-and-launch": json(GRAPH),
  })[url.pathname] ?? json({ items: [], files: [], references: [], problems: [], sessions: [], missions: [], shared_components: [], other_files: [],
    in_no_campaign: [], warnings: [], next_cursor: null }));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, bridge };
}

const line = () => within(screen.getByRole("navigation", { name: "Trail" }));
/** The trail's names, the page showing in brackets. */
const trail = () => [...screen.getByRole("navigation", { name: "Trail" }).querySelectorAll("a, [aria-current]")]
  .map((item) => (item.getAttribute("aria-current") ? `[${item.textContent}]` : item.textContent));
const tabs = () => within(screen.getByRole("tablist", { name: "Pages" })).getAllByRole("tab").map((tab) => tab.textContent);

test("following links grows the trail; a page on it is gone back to, the later ones staying until another is opened", async () => {
  const { router } = renderAt("/campaigns");
  await waitFor(() => expect(trail()).toEqual(["[Campaigns]"]));
  fireEvent.click(await screen.findByRole("link", { name: "vit" }));
  await waitFor(() => expect(trail()).toEqual(["Campaigns", "[Campaign vit]"]));

  fireEvent.click(line().getByRole("link", { name: "Campaigns" }));
  await waitFor(() => expect(trail()).toEqual(["[Campaigns]", "Campaign vit"]));
  expect(line().getByRole("link", { name: "Campaign vit" }).hasAttribute("data-later")).toBe(true);
  router.history.back();
  await waitFor(() => expect(trail()).toEqual(["Campaigns", "[Campaign vit]"]));
  expect(tabs()).toEqual(["Campaign · vit"]);
});

test("a launch opened on its own starts under its mission and campaign", async () => {
  const { router } = renderAt(`/launches/${TRAINING}`);
  await waitFor(() => expect(trail()).toEqual(["Campaign vit", "Mission sweep", `[Launch ${at(TRAINING)}]`]));
  fireEvent.click(line().getByRole("link", { name: "Mission sweep" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/missions/${SWEEP}`));
  expect(trail()).toEqual(["Campaign vit", "[Mission sweep]", `Launch ${at(TRAINING)}`]);
  expect(tabs()).toHaveLength(1);
});

test("an analysis launch starts under the launch it analyses, and is called an analysis", async () => {
  renderAt(`/launches/${ANALYSIS}`);
  await waitFor(() => expect(trail()).toEqual(["Campaign vit", "Mission sweep", `Launch ${at(TRAINING)}`, `[Analysis ${at(ANALYSIS)}]`]));
});

test("what its address says of a page starts its trail without the graph", async () => {
  const { bridge } = renderAt("/hosts/box/settings");
  await waitFor(() => expect(trail()).toEqual(["Hosts", "Host box", "[Settings]"]));
  expect(bridge.asked.some((url) => url.pathname.includes("/graphs/"))).toBe(false);
});

test("a page of the trail opens in its tab also when open in another, and with Ctrl held in a tab of its own", async () => {
  renderAt("/campaigns");
  fireEvent.click(await screen.findByRole("link", { name: "vit" }));
  await waitFor(() => expect(trail()).toEqual(["Campaigns", "[Campaign vit]"]));
  fireEvent.click(line().getByRole("link", { name: "Campaigns" }), { ctrlKey: true });
  await waitFor(() => expect(tabs()).toEqual(["Campaign · vit", "Campaigns"]));
  expect(trail()).toEqual(["[Campaigns]"]);
  fireEvent.click(screen.getAllByRole("tab")[0]!);
  fireEvent.click(await waitFor(() => line().getByRole("link", { name: "Campaigns" })));
  await waitFor(() => expect(trail()).toEqual(["[Campaigns]", "Campaign vit"]));
  expect(tabs()).toEqual(["Campaigns", "Campaigns"]);
});

test("a closed tab opens again with its trail, from the strip or a tab's menu", async () => {
  renderAt("/campaigns");
  fireEvent.click(await screen.findByRole("link", { name: "vit" }));
  await waitFor(() => expect(trail()).toEqual(["Campaigns", "[Campaign vit]"]));
  expect(screen.queryByRole("button", { name: "Reopen closed tab" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close Campaign · vit" }));
  await waitFor(() => expect(tabs()).toEqual(["Launches"]));
  fireEvent.click(screen.getByRole("button", { name: "Reopen closed tab" }));
  await waitFor(() => expect(trail()).toEqual(["Campaigns", "[Campaign vit]"]));

  fireEvent.click(screen.getByRole("button", { name: "Close Campaign · vit" }));
  fireEvent.contextMenu(screen.getAllByRole("tab")[0]!);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Reopen closed tab" }));
  await waitFor(() => expect(trail()).toEqual(["Campaigns", "[Campaign vit]"]));
});

test("a page opened on its own goes back to what it belongs to, with no way up besides", async () => {
  renderAt("/hosts/box/settings");
  await waitFor(() => expect(trail()).toEqual(["Hosts", "Host box", "[Settings]"]));
  expect((await screen.findByRole("link", { name: "Back to Host box" })).getAttribute("href")).toBe("/hosts/box");
  expect(screen.queryByRole("link", { name: /^Up to / })).toBeNull();
});
