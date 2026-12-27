/** A page open in a tab is not opened again by a link to it with another search: its tab shows, at the link's. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider } from "../api/hooks";
import { fakeBridge, json } from "../api/testing";
import { routeTree } from "./router";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const CAMPAIGNS = [{ name: "vit", description: "", folder: "campaigns/vit", problem: null, sessions: [], missions: [], shared_components: [] }];

function renderAt(path: string) {
  const bridge = fakeBridge((url) =>
    url.pathname === "/api/v1/meta" ? json(META)
      : url.pathname === "/api/v1/campaigns" ? json(CAMPAIGNS)
        : json({ items: [], files: [], references: [], problems: [], sessions: [], missions: [],
          shared_components: [], other_files: [], in_no_campaign: [], warnings: [], next_cursor: null }));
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
  return router;
}

const titles = () => within(screen.getByRole("tablist", { name: "Pages" })).queryAllByRole("tab").map((tab) => tab.textContent);
const showing = () => screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent;

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("a link with a search to a page open in another tab shows that tab, at the link's search, and opens no other", async () => {
  const router = renderAt("/campaigns/vit");
  await waitFor(() => expect(titles()).toHaveLength(1));
  const [campaign] = titles();
  // Another kind of page, from outside the page: a tab of its own.
  await act(() => router.navigate({ to: "/hosts" }));
  await waitFor(() => expect(titles()).toEqual([campaign, "Hosts"]));
  expect(showing()).toBe("Hosts");

  // From there, the campaign's page at one of its parts: its tab, taken there; not a second tab of it.
  await act(() => router.navigate({ to: "/campaigns/$campaign", params: { campaign: "vit" }, search: { tab: "shared" } }));
  await waitFor(() => expect(showing()).toBe(campaign));
  expect(titles()).toEqual([campaign, "Hosts"]);
  await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "shared" }));
  expect(router.state.location.pathname).toBe("/campaigns/vit");
});
