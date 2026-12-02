/** The main area's page tabs: a link opens its page in the tab it is in;
 * with Cmd or Ctrl held, or the middle button, in a tab of its own; every
 * route says its tab's title. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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

function renderAt(path: string) {
  const bridge = fakeBridge((url) =>
    url.pathname === "/api/v1/meta"
      ? json(META)
      : json({ items: [], warnings: [], next_cursor: null }),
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

const tabs = () =>
  within(screen.getByRole("tablist", { name: "Pages" })).getAllByRole("tab");
const titles = () => tabs().map((tab) => tab.textContent);
const showing = () =>
  tabs().find((tab) => tab.getAttribute("aria-selected") === "true")
    ?.textContent;
const pages = () => within(screen.getByRole("navigation", { name: "Pages" }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("every route says its tab's title", () => {
  const router = createRouter({ routeTree });
  for (const route of Object.values(router.routesById)) {
    expect(
      typeof (route.options.staticData as { title?: unknown } | undefined)
        ?.title,
      route.id,
    ).toBe("function");
  }
});

test("a link opens in the tab it is in; Cmd/Ctrl or the middle button opens a tab of its own", async () => {
  const router = renderAt("/hosts");
  await waitFor(() => expect(titles()).toEqual(["Hosts"]));

  fireEvent.click(pages().getByRole("link", { name: "Comparisons" }), {
    ctrlKey: true,
  });
  await waitFor(() => expect(titles()).toEqual(["Hosts", "Comparisons"]));
  expect(showing()).toBe("Comparisons");
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/comparisons"),
  );

  // A plain click: the page in the tab showing.
  fireEvent.click(pages().getByRole("link", { name: "Starred & tagged" }));
  await waitFor(() => expect(titles()).toEqual(["Hosts", "Starred & tagged"]));
  expect(router.state.location.pathname).toBe("/annotations");

  fireEvent(
    pages().getByRole("link", { name: "Comparisons" }),
    new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
  );
  await waitFor(() =>
    expect(titles()).toEqual(["Hosts", "Starred & tagged", "Comparisons"]),
  );

  // A page already open: its tab shows.
  fireEvent.click(pages().getByRole("link", { name: "Starred & tagged" }), {
    metaKey: true,
  });
  await waitFor(() => expect(showing()).toBe("Starred & tagged"));
  expect(titles()).toHaveLength(3);
  fireEvent.click(tabs()[0]!);
  await waitFor(() => expect(router.state.location.pathname).toBe("/hosts"));

  fireEvent.click(tabs()[1]!);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/annotations"),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Close Starred & tagged" }),
  );
  await waitFor(() => expect(titles()).toEqual(["Hosts", "Comparisons"]));
  expect(showing()).toBe("Comparisons");
}, 15_000);

test("the open tabs are there again after a reload, and an address from outside moves the tab showing", async () => {
  const first = renderAt("/hosts");
  await waitFor(() => expect(titles()).toEqual(["Hosts"]));
  fireEvent.click(pages().getByRole("link", { name: "Comparisons" }), {
    ctrlKey: true,
  });
  await waitFor(() => expect(titles()).toEqual(["Hosts", "Comparisons"]));
  void first;
  cleanup();

  const router = renderAt("/hosts");
  await waitFor(() => expect(titles()).toEqual(["Hosts", "Comparisons"]));
  expect(showing()).toBe("Hosts");
  await router.navigate({ to: "/runs" });
  await waitFor(() => expect(titles()).toEqual(["Run records", "Comparisons"]));
  await router.navigate({ href: "/comparisons" });
  await waitFor(() => expect(showing()).toBe("Comparisons"));
  expect(titles()).toEqual(["Run records", "Comparisons"]);
}, 15_000);

test("a tab's menu opens on a right click, not on the click that selects the tab", async () => {
  renderAt("/hosts");
  const tab = await screen.findByRole("tab", { selected: true });
  fireEvent.click(tab);
  await new Promise((done) => setTimeout(done, 300));
  expect(screen.queryByText("Close others")).toBeNull();
  fireEvent.contextMenu(tab);
  expect(await screen.findByText("Close others")).toBeTruthy();
});

test("the hosts are a panel at the foot of the left strip; the run records are beside the operations", async () => {
  renderAt("/comparisons");
  const left = within(await screen.findByRole("navigation", { name: "left tool windows" })).getAllByRole("button");
  expect(left.map((button) => button.getAttribute("aria-label"))).toEqual(["Campaigns", "Components", "Hosts"]);
  expect(left[2]!.parentElement).not.toBe(left[0]!.parentElement);
  const right = within(screen.getByRole("navigation", { name: "right tool windows" })).getAllByRole("button");
  expect(right.map((button) => button.getAttribute("aria-label"))).toEqual(["Operations", "Run records"]);
  fireEvent.click(left[2]!);
  expect(await screen.findByRole("region", { name: "Hosts" })).toBeTruthy();
  fireEvent.click(left[0]!);
  const campaigns = await screen.findByRole("region", { name: "Campaigns" });
  expect((await within(campaigns).findByRole("link", { name: "Browse everything" })).getAttribute("href")).toContain("/campaigns");
});
