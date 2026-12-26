/** An action followed in its own place: once confirmed, its button becomes how far the operation is, then how it
 * ended; it is still there when what holds it is opened again. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { event, fakeBridge, json, message } from "../../api/testing";
import { KeptStore } from "../../ui/kept";
import { OperationInPlace } from "./OperationInPlace";

afterEach(cleanup);

const SUMMARY = { kind: "fetch", mission: "sweep-2", would_do: ["fetch sweep-2's metrics"], files: 40, bytes_to_fetch: 4096,
  total_bytes: 4096, present: 0, present_bytes: 0 };

/** A followed stream: its events, then open until the test ends. */
function followed(...pieces: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({ start(controller) { for (const piece of pieces) controller.enqueue(encoder.encode(piece)); } }),
    { headers: { "content-type": "text/event-stream" } });
}

function record(state: string) {
  return { operation: "op-1", kind: "fetch", mission: "sweep-2", state, summary: SUMMARY, created: "2026-12-23T10:00:00Z",
    finished: state === "running" ? null : "2026-12-23T10:01:00Z", cancel_requested: false, result: null, error: null, question: null };
}

/** The action in a place that can be closed and opened again (as a dropdown is). */
function Holder() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen((was) => !was)}>Toggle</button>
      {open && <OperationInPlace kind="fetch" request={{ mission: "sweep-2", state: "all", checkpoints: "none", logs: false }} label="Fetch #2" />}
    </>
  );
}

function renderIt(state: () => string) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/operations/fetch/prepare") {
      return json({ prepared: "p1", kind: "fetch", mission: "sweep-2", expires: "2026-12-23T10:10:00Z", summary: SUMMARY, warnings: [] });
    }
    if (url.pathname === "/api/v1/operations/fetch") return json(record("running"), 202);
    if (url.pathname === "/api/v1/operations/op-1") return json(record(state()));
    if (url.pathname === "/api/v1/operations/op-1/events") {
      return followed(message("events", "e1", { events: [event("operation.amount_done", 1, {
        activity: "fetch", target: "sweep-2", done: 12, total: 40, unit: "files", bytes_done: 0, elapsed_seconds: 2, finished: false, details: {},
      })], reset: false }));
    }
    return undefined;
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <KeptStore><Holder /></KeptStore>
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return bridge;
}

test("a confirmed action becomes its progress where its button was, and stays so when opened again", async () => {
  let state = "running";
  renderIt(() => state);

  fireEvent.click(await screen.findByRole("button", { name: "Fetch #2" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

  const progress = await screen.findByRole("status", { name: "Fetch #2: under way" });
  expect(await within(progress).findByRole("progressbar")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Fetch #2" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Toggle" }));          // closed …
  fireEvent.click(screen.getByRole("button", { name: "Toggle" }));          // … and opened again
  expect(await screen.findByRole("status", { name: /^Fetch #2: / })).toBeTruthy();

  state = "failed";
  expect(await screen.findByRole("status", { name: "Fetch #2: failed" }, { timeout: 3000 })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Again" }));
  expect(await screen.findByRole("button", { name: "Fetch #2" })).toBeTruthy();
});
