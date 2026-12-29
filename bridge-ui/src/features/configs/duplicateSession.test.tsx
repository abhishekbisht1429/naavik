/** Duplicating a session file: a copy beside it, under a name no file there has, written from the file as saved. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { DuplicateSession } from "./DuplicateSession";

const FOLDER = "campaigns/vit/sessions/";
const PATH = `${FOLDER}small.yaml`;

afterEach(cleanup);

/** The icon for `PATH`, where the files at `others` are too; `refuse`: the bridge refuses the copy, saying so. */
function show({ others = [], refuse, disabled = null }: { others?: string[]; refuse?: string; disabled?: string | null } = {}) {
  const bridge = fakeBridge((url: URL, sent) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" });
    if (url.pathname === "/api/v1/config-graph") {
      return json({ files: [PATH, ...others].map((path) => ({ path, kind: "session" })), references: [], problems: [] });
    }
    if (url.pathname === `/api/v1/configs/${PATH}`) return json({ path: PATH, sources: [{ path: PATH, sha256: "abc", depth: 0 }] });
    if (url.pathname === "/api/v1/configs" && sent.method === "POST") {
      if (refuse) return json({ code: "invalid", message: refuse, problems: [] }, 422);
      return json({ path: (sent.body as { target: string }).target, sha256: "def", version: "v1", history_problem: null }, 201);
    }
    return undefined;
  });
  const onDuplicated = vi.fn();
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <DuplicateSession path={PATH} disabled={disabled} onDuplicated={onDuplicated} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { onDuplicated, posted: () => bridge.sent.filter((item) => item.method === "POST").map((item) => item.body) };
}

async function opened() {
  fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Duplicate small" }));
  const name = dialog.getByLabelText("Name") as HTMLInputElement;
  await waitFor(() => expect(name.value).not.toBe(""));
  return { dialog, name, duplicate: dialog.getByRole("button", { name: "Duplicate" }) as HTMLButtonElement };
}

test("the copy is written beside the session, with no changes, and given to whoever opens it", async () => {
  const { onDuplicated, posted } = show();
  const { name, duplicate } = await opened();
  expect(name.value).toBe("small-copy");
  await waitFor(() => expect(duplicate.disabled).toBe(false));
  fireEvent.click(duplicate);
  await waitFor(() => expect(onDuplicated).toHaveBeenCalledWith(`${FOLDER}small-copy.yaml`));
  expect(posted()).toEqual([{
    edit: { base_file: PATH, sources: [{ path: PATH, sha256: "abc" }], overrides: [] }, target: `${FOLDER}small-copy.yaml`,
  }]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the name offered is free in the session's folder; one taken there, or naming a folder, cannot be used", async () => {
  const { posted } = show({ others: [`${FOLDER}small-copy.yaml`, "campaigns/other/sessions/small-copy-2.yaml", `${FOLDER}large.yaml`] });
  const { dialog, name, duplicate } = await opened();
  expect(name.value).toBe("small-copy-2");
  await waitFor(() => expect(duplicate.disabled).toBe(false));

  fireEvent.change(name, { target: { value: "large.yaml" } });
  expect(dialog.getByText(/large already exists/)).toBeTruthy();
  expect(duplicate.disabled).toBe(true);
  for (const value of ["../small", "deep/small", "..", " "]) {
    fireEvent.change(name, { target: { value } });
    expect(duplicate.disabled).toBe(true);
  }
  fireEvent.change(name, { target: { value: "tiny.yaml" } });
  expect(dialog.getByText(`written as ${FOLDER}tiny.yaml`)).toBeTruthy();
  expect(duplicate.disabled).toBe(false);
  expect(posted()).toEqual([]);
});

test("a copy the bridge refuses says why, and nothing opens", async () => {
  const { onDuplicated } = show({ refuse: "missing.yaml, which it includes, does not exist" });
  const { dialog, duplicate } = await opened();
  await waitFor(() => expect(duplicate.disabled).toBe(false));
  fireEvent.click(duplicate);
  expect(await dialog.findByText(/missing.yaml, which it includes/)).toBeTruthy();
  expect(onDuplicated).not.toHaveBeenCalled();
});

test("it waits where the session has changes not saved", () => {
  show({ disabled: "Save or discard the changes first" });
  expect((screen.getByRole("button", { name: "Duplicate" }) as HTMLButtonElement).disabled).toBe(true);
});
