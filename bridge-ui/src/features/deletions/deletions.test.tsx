import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { DeleteButton } from "./DeleteButton";
import { GoneFile } from "./GoneFile";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const SESSION = "sessions/small.yaml";
const MISSION = "missions/sweep.yaml";
const LAUNCH = "sweep-20261217T000001Z-000000000001";

afterEach(cleanup);

type Answer = (url: URL, sent: Sent) => Response | undefined;

function renderWith(answer: Answer, content: ReactNode | null, path = "/") {
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url, sent)));
  const router = createRouter({
    routeTree: content === null ? routeTree : createRootRoute({ component: () => content }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return bridge;
}

function plan(overrides: Record<string, unknown> = {}) {
  return {
    files: [SESSION], launches: [], blocked_by: [], kept: [], warnings: [], problems: [], deletable: true, ...overrides,
  };
}

function deletion(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, time: "2026-12-17T10:00:00Z", summary: `delete ${SESSION}`, restored: null, gone: true,
    files: [{ path: SESSION, history: "session-configs", back: false }], launches: [], ...overrides,
  };
}

test("what depends on a file is in the way of deleting it, said in words, and Delete cannot be used", async () => {
  renderWith((url) => (url.pathname === "/api/v1/deletions/plan"
    ? json(plan({ deletable: false, blocked_by: [{ kind: "file", name: MISSION, reason: "runs", of: SESSION }] }))
    : undefined), <DeleteButton targets={{ files: [SESSION] }} label="small" />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete small" });

  expect(await within(dialog).findByText(`${MISSION} runs ${SESSION}`)).toBeTruthy();
  expect(within(dialog).getByText(SESSION)).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Delete" }).hasAttribute("disabled")).toBe(true);
});

test("a launch still running is in the way; a launch's results are said to stay on its host", async () => {
  renderWith((url) => (url.pathname === "/api/v1/deletions/plan"
    ? json(plan({
      files: [], launches: [LAUNCH], deletable: false,
      blocked_by: [{ kind: "launch", name: LAUNCH, reason: "running", of: LAUNCH }],
      kept: [{ launch: LAUNCH, host: "gpu-box" }],
    }))
    : undefined), <DeleteButton targets={{ launches: [LAUNCH] }} label={`launch ${LAUNCH}`} withText />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const dialog = await screen.findByRole("dialog", { name: `Delete launch ${LAUNCH}` });

  expect(await within(dialog).findByText(`${LAUNCH} is still running: cancel it first`)).toBeTruthy();
  expect(within(dialog).getByText(/Its launch's results stay on gpu-box/)).toBeTruthy();
});

test("a deletion nothing is in the way of is made as planned and told to the page", async () => {
  const onDeleted = vi.fn();
  const bridge = renderWith((url) => {
    if (url.pathname === "/api/v1/deletions/plan") return json(plan());
    if (url.pathname === "/api/v1/deletions") return json(deletion("d1"), 201);
    return undefined;
  }, <DeleteButton targets={{ files: [SESSION] }} label="small" onDeleted={onDeleted} />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete small" });
  expect(within(dialog).getByText(/You can restore it from/)).toBeTruthy();
  const remove = within(dialog).getByRole("button", { name: "Delete" });
  await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));

  fireEvent.click(remove);

  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(expect.objectContaining({ id: "d1" })));
  expect(bridge.sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/deletions")?.body)
    .toEqual({ files: [SESSION], launches: [], campaigns: [] });
});

test("Deleted lists deletions as they stand; one opened shows its files as deleted and is restored", async () => {
  const restored = deletion("d0", {
    summary: "delete missions/old.yaml", time: "2026-12-16T10:00:00Z", restored: "2026-12-16T11:00:00Z", gone: false,
    files: [{ path: "missions/old.yaml", history: "mission-files", back: true }],
  });
  const gone = deletion("d1", { launches: [{ launch: LAUNCH, back: false }] });
  const bridge = renderWith((url) => {
    if (url.pathname === "/api/v1/deletions") return json([gone, restored]);
    if (url.pathname === `/api/v1/deletions/d1/files/${SESSION}`) return json({ path: SESSION, text: "seed: 7\n" });
    if (url.pathname === "/api/v1/deletions/d1/restore/plan") {
      return json({ deletion: "d1", files: [SESSION], launches: [LAUNCH], problems: [], restorable: true });
    }
    if (url.pathname === "/api/v1/deletions/d1/restore") return json({ ...gone, gone: false }, 201);
    return undefined;
  }, null, "/deleted");

  const list = await screen.findByLabelText("Deletions");
  const cards = within(list).getAllByLabelText(/^Deletion: /);
  expect(cards.map((card) => within(card).getByText(/^Delete /).textContent)).toEqual([`Delete ${SESSION}`, "Delete missions/old.yaml"]);
  const [newest, older] = cards as [HTMLElement, HTMLElement];
  expect(within(newest).getByText("Deleted")).toBeTruthy();
  expect(within(older).getByText("Restored")).toBeTruthy();
  expect(within(older).queryByRole("button", { name: "Restore" })).toBeNull();

  fireEvent.click(within(newest).getByRole("button", { name: "Open" }));
  expect(await within(newest).findByText(LAUNCH)).toBeTruthy();
  fireEvent.click(within(newest).getByRole("button", { name: "Show as deleted" }));
  expect((await within(newest).findByLabelText(`${SESSION} as deleted`)).textContent).toBe("seed: 7\n");

  fireEvent.click(within(newest).getByRole("button", { name: "Restore" }));
  const dialog = await screen.findByRole("dialog", { name: "Restore what was deleted" });
  expect(await within(dialog).findByText("1 file and 1 launch come back as they were.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/deletions/d1/restore")).toBe(true));
});

test("a restore something is in the way of says what, and cannot be made", async () => {
  renderWith((url) => {
    if (url.pathname === "/api/v1/deletions") return json([deletion("d1")]);
    if (url.pathname === "/api/v1/deletions/d1/restore/plan") {
      return json({ deletion: "d1", files: [SESSION], launches: [], restorable: false,
        problems: [{ message: `${SESSION}: a file is there again`, code: "conflict", location: null }] });
    }
    return undefined;
  }, null, "/deleted?deletion=d1");

  const restore = await screen.findByRole("button", { name: "Restore" });
  fireEvent.click(restore);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(`${SESSION}: a file is there again`)).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Restore" }).hasAttribute("disabled")).toBe(true);
});

test("a launch's file deleted here links to its deletion; one gone otherwise is brought back as launched", async () => {
  renderWith((url) => (url.pathname === "/api/v1/deletions" && url.searchParams.get("file") === MISSION
    ? json([deletion("d1", { files: [{ path: MISSION, history: "mission-files", back: false }] })])
    : undefined), <GoneFile file={MISSION} launch={LAUNCH} />);
  const link = await screen.findByRole("link", { name: "restore it from Deleted" });
  expect(link.getAttribute("href")).toBe("/deleted?deletion=d1");
  cleanup();

  const bridge = renderWith((url) => {
    if (url.pathname === "/api/v1/deletions") return json([]);
    if (url.pathname === "/api/v1/launched-files/bring-back") return json({ path: MISSION }, 201);
    return undefined;
  }, <GoneFile file={MISSION} launch={LAUNCH} />);
  expect(await screen.findByText(/no longer in the repository/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Bring back as launched" }));
  await waitFor(() => expect(bridge.sent.find((item) => item.url.pathname === "/api/v1/launched-files/bring-back")?.body)
    .toEqual({ launch: LAUNCH }));
});

test("the page of a launch deleted here says so, with where it is restored; one never here says it is not found", async () => {
  renderWith((url) => (url.pathname === "/api/v1/deletions" && url.searchParams.get("launch") === LAUNCH
    ? json([deletion("d1", { files: [], launches: [{ launch: LAUNCH, back: false }] })])
    : url.pathname === "/api/v1/deletions" ? json([]) : undefined), null, `/launches/${LAUNCH}`);
  expect(await screen.findByText(/This launch was deleted/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "restore it from Deleted" }).getAttribute("href")).toBe("/deleted?deletion=d1");
  cleanup();

  renderWith((url) => (url.pathname === "/api/v1/deletions" ? json([]) : undefined), null, "/launches/other-20261217T000003Z-000000000003");
  expect(await screen.findByText(/no \/api\/v1\/missions/)).toBeTruthy();
  expect(screen.queryByText(/This launch was deleted/)).toBeNull();
});
