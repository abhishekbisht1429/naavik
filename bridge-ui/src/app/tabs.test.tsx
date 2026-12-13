/** The main area's page tabs: a link to a page open in a tab shows that tab;
 * else a link in the page showing opens in its tab; one
 * from the top bar to another kind of page opens it in a tab of its own, one
 * to the same kind in the tab it is in; with Cmd or Ctrl held, or the middle
 * button, always in a tab of its own; every route says its tab's title and
 * its kind. */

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
import { samePlace } from "./PageTabs";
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

const tabs = () =>
  within(screen.getByRole("tablist", { name: "Pages" })).getAllByRole("tab");
const titles = () => tabs().map((tab) => tab.textContent);
const showing = () =>
  tabs().find((tab) => tab.getAttribute("aria-selected") === "true")
    ?.textContent;
const pages = () => within(screen.getByRole("navigation", { name: "Pages" }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("every route says its tab's title, and its kind of page", () => {
  const router = createRouter({ routeTree });
  for (const route of Object.values(router.routesById)) {
    expect(
      typeof (route.options.staticData as { title?: unknown } | undefined)
        ?.title,
      route.id,
    ).toBe("function");
    if (route.id !== "__root__")
      expect(
        typeof (route.options.staticData as { kind?: unknown }).kind,
        route.id,
      ).toBe("string");
  }
});

test("a link to another kind of page opens a tab of its own, as Cmd/Ctrl or the middle button always do", async () => {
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

  // A plain click, to another kind of page.
  fireEvent.click(pages().getByRole("link", { name: "Starred & tagged" }));
  await waitFor(() =>
    expect(titles()).toEqual(["Hosts", "Comparisons", "Starred & tagged"]),
  );
  await waitFor(() => expect(showing()).toBe("Starred & tagged"));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/annotations"),
  );

  fireEvent.click(pages().getByRole("link", { name: "Comparisons" }));
  // Already open: its tab shows.
  await waitFor(() => expect(showing()).toBe("Comparisons"));
  expect(titles()).toHaveLength(3);

  // The middle button opens a page that is not open in a tab of its own.
  fireEvent(
    within(await screen.findByRole("banner")).getByRole("link", { name: "repo" }),
    new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
  );
  await waitFor(() => expect(showing()).toBe("Campaigns"));
  expect(titles()).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: "Close Campaigns" }));
  await waitFor(() => expect(titles()).toHaveLength(3));
  fireEvent.click(tabs()[0]!);
  await waitFor(() => expect(router.state.location.pathname).toBe("/hosts"));

  fireEvent.click(tabs()[2]!);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/annotations"),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Close Starred & tagged" }),
  );
  await waitFor(() => expect(titles()).toEqual(["Hosts", "Comparisons"]));
  expect(showing()).toBe("Comparisons");
}, 15_000);

test("the open tabs are there again after a reload, and an address from outside opens as a link to it does; back returns", async () => {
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
  await router.navigate({ to: "/operations" });
  await waitFor(() =>
    expect(titles()).toEqual(["Hosts", "Action history", "Comparisons"]),
  );
  expect(showing()).toBe("Action history");
  await router.navigate({ href: "/comparisons" });
  await waitFor(() => expect(showing()).toBe("Comparisons"));
  expect(titles()).toHaveLength(3);
  router.history.back();
  await waitFor(() => expect(showing()).toBe("Action history"));
  expect(titles()).toHaveLength(3);
}, 15_000);

test("a link in the page showing shows the tab its page is open in, else opens in its tab; with Cmd/Ctrl in a tab of its own", async () => {
  const router = renderAt("/campaigns");
  await waitFor(() => expect(titles()).toEqual(["Campaigns"]));

  fireEvent.click(await screen.findByRole("link", { name: "vit" }), { ctrlKey: true });
  await waitFor(() => expect(titles()).toHaveLength(2));
  const [, vit] = titles();
  fireEvent.click(tabs()[0]!);
  await waitFor(() => expect(showing()).toBe("Campaigns"));

  // Its page open in the other tab: that tab shows, this one stays where it was.
  fireEvent.click(await screen.findByRole("link", { name: "vit" }));
  await waitFor(() => expect(tabs()[1]!.getAttribute("aria-selected")).toBe("true"));
  expect(router.state.location.pathname).toBe("/campaigns/vit");
  expect(titles()).toEqual(["Campaigns", vit]);

  // Not open elsewhere: the link opens in the tab showing, as a browser follows one.
  fireEvent.click(screen.getByRole("button", { name: `Close ${vit}` }));
  await waitFor(() => expect(showing()).toBe("Campaigns"));
  fireEvent.click(await screen.findByRole("link", { name: "vit" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/campaigns/vit"));
  expect(titles()).toEqual([vit]);
});

test("a page of the same kind opens in the tab showing", async () => {
  const router = renderAt("/campaigns/one");
  await waitFor(() => expect(titles()).toEqual(["Campaign · one"]));
  await router.navigate({ href: "/campaigns/two" });
  await waitFor(() => expect(titles()).toEqual(["Campaign · two"]));
  await router.navigate({ href: "/campaigns/two#x" });
  await waitFor(() => expect(router.state.location.href).toContain("#x"));
  expect(titles()).toEqual(["Campaign · two"]);
});

test("a tab's menu opens on a right click, not on the click that selects the tab", async () => {
  renderAt("/hosts");
  const tab = await screen.findByRole("tab", { selected: true });
  fireEvent.click(tab);
  await new Promise((done) => setTimeout(done, 300));
  expect(screen.queryByText("Close others")).toBeNull();
  fireEvent.contextMenu(tab);
  expect(await screen.findByText("Close others")).toBeTruthy();
});

test("Hosts dock on the left and Action history and Launches share the top right", async () => {
  renderAt("/comparisons");
  const left = within(await screen.findByRole("navigation", { name: "left tool windows" })).getAllByRole("button");
  expect(left.map((button) => button.getAttribute("aria-label"))).toEqual(["Campaigns", "Components", "Hosts", "Project settings"]);
  expect(left[2]!.parentElement).not.toBe(left[0]!.parentElement);
  const right = within(screen.getByRole("navigation", { name: "right tool windows" })).getAllByRole("button");
  expect(right.map((button) => button.getAttribute("aria-label"))).toEqual(["Action history", "All launches"]);
  expect(right[1]!.parentElement).toBe(right[0]!.parentElement);
  fireEvent.click(left[2]!);
  expect(await screen.findByRole("region", { name: "Hosts" })).toBeTruthy();
  fireEvent.click(left[0]!);
  const campaigns = await screen.findByRole("region", { name: "Campaigns" });
  expect((await within(campaigns).findByRole("link", { name: "Browse everything" })).getAttribute("href")).toContain("/campaigns");
});

test("an address written another way is the same place: the address bar replaces it rather than adding a step", () => {
  expect(samePlace("/missions/new?from=configs/base.yaml&openedFrom=session", "/missions/new?openedFrom=session&from=configs%2Fbase.yaml")).toBe(true);
  expect(samePlace("/launches/a%20b", "/launches/a b")).toBe(true);
  expect(samePlace("/missions/new?from=a.yaml", "/missions/new?from=b.yaml")).toBe(false);
  expect(samePlace("/missions/new", "/missions/m.yaml")).toBe(false);
});
