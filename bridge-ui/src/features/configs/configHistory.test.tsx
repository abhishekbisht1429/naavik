import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { ConfigHistory } from "./ConfigHistory";

afterEach(cleanup);

const FILE = "campaigns/vit/missions/sweep.yaml";

const version = (id: string, minute: number, extra: object = {}) => ({
  id, parent: minute > 0 ? `p${id}` : null, time: new Date(Date.UTC(2026, 11, 9, 10, minute)).toISOString(),
  origin: "mission editor", summary: `edited ${id}`, files: [FILE], about: [FILE],
  undoes: null, redoes: null, restores: null, launches: [], ...extra,
});

function show(answer: (url: URL, sent: Sent) => Response | undefined, disabled: string | null = null) {
  const bridge = fakeBridge(answer);
  const restored: string[] = [];
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <ConfigHistory kind="mission-files" file={FILE} disabled={disabled} onRestored={() => restored.push("read again")} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { sent: bridge.sent, restored };
}

const HISTORY = [
  version("c", 40, { launches: ["sweep-2"] }),
  version("b", 12), version("a", 10),
  version("first", 0, { origin: "first recorded", summary: "recorded as found" }),
];

test("versions are listed newest first, a burst folded, launches marked", async () => {
  const { sent } = show((url) => (url.pathname === "/api/v1/config-versions" ? json(HISTORY) : undefined));

  const listed = await screen.findByLabelText("Versions");
  await within(listed).findByText("edited c");
  expect(within(listed).getByText("launched: sweep-2")).toBeTruthy();
  // b and a, two minutes apart, are one burst: a is folded under b.
  expect(within(listed).queryByText("edited a")).toBeNull();
  fireEvent.click(within(listed).getByRole("button", { name: "1 earlier changes in this burst" }));
  expect(within(listed).getByText("edited a")).toBeTruthy();
  expect(sent[0]!.url.searchParams.get("kind")).toBe("mission-files");
  expect(sent[0]!.url.searchParams.get("file")).toBe(FILE);
});

test("a version's own change is its difference from the version before it", async () => {
  const { sent } = show((url) => {
    if (url.pathname === "/api/v1/config-versions") return json(HISTORY);
    if (url.pathname.endsWith("/difference"))
      return json([{ path: FILE, difference: "--- a\n+++ b\n-seeds: [1]\n+seeds: [1, 2]\n", before_exists: true, after_exists: true }]);
    return undefined;
  });

  const row = await screen.findByLabelText("Version c");
  fireEvent.click(within(row).getByRole("button", { name: "Its change" }));

  const shown = await screen.findByLabelText("Difference");
  expect(await within(shown).findByText("+seeds: [1, 2]")).toBeTruthy();
  const asked = sent.find(({ url }) => url.pathname.endsWith("/difference"))!.url;
  expect(asked.pathname).toBe("/api/v1/config-versions/pc/difference");
  expect(asked.searchParams.get("to")).toBe("c");
});

test("a version is restored, and the page reads its files again", async () => {
  const { sent, restored } = show((url, request) => {
    if (url.pathname === "/api/v1/config-versions") return json(HISTORY);
    if (url.pathname === "/api/v1/config-versions/restore" && request.method === "POST")
      return json(version("r", 50, { origin: "restore", restores: "b" }));
    return undefined;
  });

  const row = await screen.findByLabelText("Version b");
  fireEvent.click(within(row).getByRole("button", { name: "Restore" }));

  await waitFor(() => expect(restored).toEqual(["read again"]));
  expect(sent.find(({ url }) => url.pathname.endsWith("/restore"))!.body).toEqual({ kind: "mission-files", version: "b" });
});

test("restore waits while the page has unsaved edits", async () => {
  show((url) => (url.pathname === "/api/v1/config-versions" ? json(HISTORY) : undefined), "Save or discard the changes first");
  const row = await screen.findByLabelText("Version b");
  expect((within(row).getByRole("button", { name: "Restore" }) as HTMLButtonElement).disabled).toBe(true);
});
