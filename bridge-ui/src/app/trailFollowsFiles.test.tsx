/** The page tabs and their trails when files move or go, and when the browser goes back across tabs: a file is one
 * page, at its address now, wherever it was before; a step back is taken in the tab it was made in. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../api/client";
import { BridgeProvider, CHANGED_CHANNEL, useDomainChange } from "../api/hooks";
import { fakeBridge, json } from "../api/testing";
import { routeTree } from "./router";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const OLD = "campaigns/vit/sessions/old.yaml";
const NEW = "campaigns/vit/sessions/new.yaml";
const BASE = "campaigns/vit/sessions/base.yaml";
const LAUNCH = "sweep-20261207T055700Z-0123456789ab";
const CAMPAIGNS = [{ name: "vit", description: "", folder: "campaigns/vit", problem: null, sessions: [], missions: [], shared_components: [] }];

/** Changes made from elsewhere than the page showing (a list in a tool window). */
function Elsewhere() {
  const rename = useDomainChange("/api/v1/file-renames");
  const plan = useDomainChange("/api/v1/file-renames/plan");
  const undo = useDomainChange("/api/v1/config-versions/undo");
  const remove = useDomainChange("/api/v1/deletions");
  return (
    <>
      <button onClick={() => plan.mutate({ path: OLD, name: "new" })}>plan it</button>
      <button onClick={() => rename.mutate({ path: OLD, name: "new" })}>rename it</button>
      <button onClick={() => undo.mutate({ kind: "session-configs", file: NEW })}>undo it</button>
      <button onClick={() => remove.mutate({ files: [OLD], launches: [LAUNCH], campaigns: ["vit"] })}>delete them</button>
    </>
  );
}

function renderAt(path: string) {
  const bridge = fakeBridge((url) => ({
    "/api/v1/meta": json({ naavik_version: "0.9", api_version: 1, repository: "/r" }),
    "/api/v1/campaigns": json(CAMPAIGNS),
    "/api/v1/file-renames/plan": json({ moves: [{ source: OLD, destination: NEW }], movable: true }),
    "/api/v1/file-renames": json({ moves: [{ source: OLD, destination: NEW }], version: "v1" }, 201),
    "/api/v1/config-versions/undo": json({ id: "v2", files: [OLD, NEW], moves: [{ source: NEW, destination: OLD }] }),
    "/api/v1/deletions": json({ id: "d1", files: [{ path: OLD, history: "session-configs", back: false }], launches: [{ launch: LAUNCH, back: false }] }, 201),
  })[url.pathname] ?? json({ code: "not_found", message: "no", problems: [] }, 404));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
          <Elsewhere />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, bridge };
}

const trail = () => [...screen.getByRole("navigation", { name: "Trail" }).querySelectorAll("a, [aria-current]")]
  .map((item) => (item.getAttribute("aria-current") ? `[${item.textContent}]` : item.textContent));
const tabs = () => within(screen.getByRole("tablist", { name: "Pages" })).getAllByRole("tab").map((tab) => tab.textContent);
const at = async (...pages: string[]) => await waitFor(() => expect(trail()).toEqual(pages));
/** A link to `href` followed in the page showing (`apart`: with Ctrl held). */
function follow(href: string, apart = false) {
  const page = [...document.querySelectorAll<HTMLElement>("[data-page-content]")].find((each) => each.style.display !== "none")!;
  const link = page.appendChild(document.createElement("a"));
  link.href = href;
  fireEvent.click(link, { ctrlKey: apart });
  link.remove();
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

test("a file renamed from elsewhere is the same page: on the trail once, at its new address, in the page showing too", async () => {
  const { router, bridge } = renderAt(`/sessions/${OLD}`);
  await at("[Session old]");
  await act(() => router.navigate({ to: "/sessions/$", params: { _splat: BASE } }));
  await at("Session old", "[Session base]");

  press("plan it");                                             // moves nothing yet
  await waitFor(() => expect(bridge.sent.some((each) => each.url.pathname.endsWith("/plan"))).toBe(true));
  expect(trail()).toEqual(["Session old", "[Session base]"]);
  press("rename it");
  await at("Session new", "[Session base]");

  fireEvent.click(within(screen.getByRole("navigation", { name: "Trail" })).getByRole("link", { name: "Session new" }));
  await at("[Session new]");
  expect(decodeURIComponent(router.state.location.pathname)).toBe(`/sessions/${NEW}`);

  press("undo it");                                             // the page showing goes back with its file
  await at("[Session old]");
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/sessions/${OLD}`));
  expect(tabs()).toEqual([`Session · ${OLD}`]);
});

test("the browser's back to a page from before its file was renamed goes to the file as it is now", async () => {
  const { router } = renderAt(`/sessions/${OLD}`);
  await at("[Session old]");
  await act(() => router.navigate({ to: "/sessions/$", params: { _splat: BASE } }));
  await at("Session old", "[Session base]");
  press("rename it");
  await at("Session new", "[Session base]");
  act(() => router.history.back());
  await at("[Session new]");
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/sessions/${NEW}`));
});

test("a hidden tab, and a closed one, are at a renamed file's new address; what a page was made from is too", async () => {
  const { router, bridge } = renderAt(`/missions/new?from=${encodeURIComponent(OLD)}`);
  await at("Session old", "[New mission]");
  follow(`/sessions/${OLD}`, true);
  await at("[Session old]");
  await act(() => router.navigate({ to: "/hosts" }));
  await at("[Hosts]");
  fireEvent.click(screen.getByRole("button", { name: `Close Session · ${OLD}` }));
  press("rename it");
  const kept = () => localStorage.getItem("naavik.page-tabs.v1") ?? "";
  await waitFor(() => expect(kept()).toContain("new.yaml"));
  expect(kept()).not.toContain("old.yaml");
  const mission = screen.getByRole("tab", { name: "New mission" });
  const before = bridge.asked.length;
  fireEvent.click(mission);
  await at("Session new", "[New mission]");
  expect(router.state.location.search).toMatchObject({ from: NEW });
  await waitFor(() => expect(bridge.asked.slice(before).some((url) => decodeURIComponent(url.href).includes(NEW))).toBe(true));
  expect(bridge.asked.slice(before).some((url) => decodeURIComponent(url.href).includes(OLD))).toBe(false);

  press("Reopen closed tab");
  await at("[Session new]");
});

test("what was deleted goes off the trails", async () => {
  const { router } = renderAt(`/launches/${LAUNCH}/runs/r1`);
  await waitFor(() => expect(trail().at(-1)).toBe("[Run record]"));
  await act(() => router.navigate({ to: "/launches/$launch/runs/$run", params: { launch: "other", run: "r2" } }));
  await act(() => router.navigate({ to: "/runs/$run", params: { run: "r3" } }));
  await waitFor(() => expect(trail()).toHaveLength(4));
  press("delete them");
  await waitFor(() => expect(trail()).toHaveLength(2));
  expect(trail()).toEqual(["Run record", "[Run record]"]);
});

test("a file renamed in another of the browser's tabs is followed here", async () => {
  renderAt(`/sessions/${OLD}`);
  await at("[Session old]");
  const channel = new BroadcastChannel(CHANGED_CHANNEL);
  channel.postMessage({ from: "another", relocation: { moved: { [OLD]: NEW }, gone: { files: [], launches: [], campaigns: [] } } });
  await at("[Session new]");
  channel.close();
});

test("the browser's back goes to the tab the page was in, not onto the trail of the one showing", async () => {
  const { router } = renderAt("/campaigns/vit");
  await at("[Campaign vit]");
  await act(() => router.navigate({ to: "/hosts" }));                                            // a tab of its own
  await at("[Hosts]");
  fireEvent.click(screen.getByRole("tab", { name: "Campaign · vit" }));
  await at("[Campaign vit]");
  await act(() => router.navigate({ to: "/campaigns/$campaign", params: { campaign: "other" } }));     // in the first tab
  await at("Campaign vit", "[Campaign other]");

  act(() => router.history.back());
  await at("[Campaign vit]");
  act(() => router.history.back());
  await at("[Hosts]");
  // Where the first tab was before that: it, though it has moved on since.
  act(() => router.history.back());
  await at("[Campaign vit]");
  expect(tabs()).toEqual(["Campaign · vit", "Hosts"]);
  act(() => router.history.forward());
  await at("[Hosts]");
});

test("a page's Back goes back in its tab, also when the page before is open in another", async () => {
  renderAt("/hosts/box/settings");
  await at("Hosts", "Host box", "[Settings]");
  follow("/hosts/box", true);
  await at("Hosts", "[Host box]");
  fireEvent.click(screen.getByRole("tab", { name: "Settings · box" }));
  await at("Hosts", "Host box", "[Settings]");
  fireEvent.click(await screen.findByRole("link", { name: "Back to Host box" }));
  await at("Hosts", "[Host box]");
  expect(tabs()).toEqual(["Host · box", "Host · box"]);
});
