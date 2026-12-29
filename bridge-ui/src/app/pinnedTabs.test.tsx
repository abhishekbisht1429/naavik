/** A tab pinned from its menu: in a row of its own above the others, holding its page (a link from it opens in a
 * tab of its own), unpinned by its pin. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider } from "../api/hooks";
import { fakeBridge, json } from "../api/testing";
import { routeTree } from "./router";

const META = {
  naavik_version: "0.9",
  api_version: 1,
  repository: "/work/repo",
};

const CAMPAIGNS = [{ name: "vit", description: "", folder: "campaigns/vit", problem: null, sessions: [], missions: [], shared_components: [] }];

function renderAt(path: string) {
  const bridge = fakeBridge((url) =>
    url.pathname === "/api/v1/meta"
      ? json(META)
      : url.pathname === "/api/v1/campaigns"
        ? json(CAMPAIGNS)
        : json({ items: [], files: [], references: [], problems: [], sessions: [], missions: [],
          shared_components: [], other_files: [], in_no_campaign: [], warnings: [], next_cursor: null }),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider
          bridge={{
            client: bridgeClient("t", bridge.fetcher),
            token: "t",
            fetcher: bridge.fetcher,
          }}
        >
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return router;
}

const titles = (row: string) => {
  const list = screen.queryByRole("tablist", { name: row });
  return list ? within(list).queryAllByRole("tab").map((tab) => tab.textContent) : null;
};
const showing = () => screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent;

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("a tab pinned goes to a row of its own above the others and holds its page; its pin unpins it", async () => {
  const router = renderAt("/campaigns");
  await waitFor(() => expect(titles("Pages")).toEqual(["Campaigns"]));
  expect(titles("Pinned pages")).toBeNull();

  fireEvent.contextMenu(screen.getByRole("tab", { name: "Campaigns" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
  await waitFor(() => expect(titles("Pinned pages")).toEqual(["Campaigns"]));
  expect(titles("Pages")).toEqual([]);
  const rows = screen.getAllByRole("tablist").map((list) => list.getAttribute("aria-label"));
  expect(rows.indexOf("Pinned pages")).toBeLessThan(rows.indexOf("Pages"));
  expect(screen.queryByRole("button", { name: "Close Campaigns" })).toBeNull();

  // A link in its page opens in a tab of its own; the pinned tab stays at its page.
  fireEvent.click(await screen.findByRole("link", { name: "vit" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/campaigns/vit"));
  await waitFor(() => expect(titles("Pages")).toHaveLength(1));
  const [vit] = titles("Pages")!;
  expect([titles("Pinned pages"), showing()]).toEqual([["Campaigns"], vit]);
  fireEvent.click(screen.getByRole("tab", { name: "Campaigns" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/campaigns"));

  fireEvent.click(screen.getByRole("button", { name: "Unpin Campaigns" }));
  await waitFor(() => expect(titles("Pinned pages")).toBeNull());
  expect(titles("Pages")).toEqual(["Campaigns", vit]);
  expect(screen.getByRole("button", { name: "Close Campaigns" })).toBeTruthy();
}, 15_000);

test("a pinned tab's menu closes it and unpins it", async () => {
  renderAt("/hosts");
  await waitFor(() => expect(titles("Pages")).toEqual(["Hosts"]));
  fireEvent.click(within(screen.getByRole("navigation", { name: "Pages" })).getByRole("link", { name: "Comparisons" }), { ctrlKey: true });
  await waitFor(() => expect(titles("Pages")).toEqual(["Hosts", "Comparisons"]));
  fireEvent.contextMenu(screen.getByRole("tab", { name: "Hosts" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
  await waitFor(() => expect(titles("Pinned pages")).toEqual(["Hosts"]));

  fireEvent.contextMenu(screen.getByRole("tab", { name: "Hosts" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Unpin" }));
  await waitFor(() => expect(titles("Pinned pages")).toBeNull());
  expect(titles("Pages")).toEqual(["Hosts", "Comparisons"]);

  fireEvent.contextMenu(screen.getByRole("tab", { name: "Hosts" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
  await waitFor(() => expect(titles("Pinned pages")).toEqual(["Hosts"]));
  fireEvent.contextMenu(screen.getByRole("tab", { name: "Hosts" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close" }));
  await waitFor(() => expect(titles("Pinned pages")).toBeNull());
  expect(titles("Pages")).toEqual(["Comparisons"]);
}, 15_000);
