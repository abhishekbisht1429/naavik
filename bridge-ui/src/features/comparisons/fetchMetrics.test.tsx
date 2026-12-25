/** A fetch of metrics starts with one click (it destroys nothing and can be repeated): its plan is shown only when
 * something is wrong with it. What confirms as ever still asks. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { KeptStore } from "../../ui/kept";
import { OperationInPlace } from "../operations/OperationInPlace";
import { FetchMetrics } from "./FetchMetrics";

afterEach(cleanup);

const SUMMARY = { kind: "fetch", mission: "sweep-2", would_do: ["fetch sweep-2's metrics"], files: 40, bytes_to_fetch: 4096,
  total_bytes: 4096, present: 0, present_bytes: 0 };
const RECORD = { operation: "op-1", kind: "fetch", mission: "sweep-2", state: "running", summary: SUMMARY, created: "2026-12-23T10:00:00Z",
  finished: null, cancel_requested: false, result: null, error: null, question: null };
const STARTS = "/api/v1/operations/fetch";

function renderIt(shown: ReactNode, { warnings = [] as string[], starts = true } = {}) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === `${STARTS}/prepare`) {
      return json({ prepared: "p1", kind: "fetch", mission: "sweep-2", expires: "2026-12-23T10:10:00Z", summary: SUMMARY, warnings });
    }
    if (url.pathname === STARTS) {
      return starts ? json(RECORD, 202) : json({ code: "host_unreachable", message: "cluster does not answer", problems: [] }, 409);
    }
    if (url.pathname === "/api/v1/operations/op-1") return json(RECORD);
    return undefined;
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <KeptStore>{shown}</KeptStore>
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { started: () => bridge.sent.filter((request) => request.url.pathname === STARTS) };
}

test("a click on a fetch of metrics starts it, followed in place, with no box to confirm", async () => {
  const { started } = renderIt(<FetchMetrics mission="sweep-2" label="Fetch #2" inPlace />);

  fireEvent.click(await screen.findByRole("button", { name: "Fetch #2" }));

  expect(await screen.findByRole("status", { name: "Fetch #2: under way" })).toBeTruthy();
  expect(started().map((request) => request.body)).toEqual([{ prepared: "p1" }]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
});

test("a fetch of metrics whose plan warns shows the plan and waits to be confirmed", async () => {
  const { started } = renderIt(<FetchMetrics mission="sweep-2" label="Fetch #2" inPlace />,
    { warnings: ["cluster was last reached 3 days ago"] });

  fireEvent.click(await screen.findByRole("button", { name: "Fetch #2" }));

  const box = await screen.findByRole("dialog", { name: "Fetch #2" });
  expect(within(box).getByText("cluster was last reached 3 days ago")).toBeTruthy();
  expect(within(within(box).getByRole("list", { name: "What it would do" })).getByText("fetch sweep-2's metrics")).toBeTruthy();
  expect(started()).toHaveLength(0);

  fireEvent.click(within(box).getByRole("button", { name: "Confirm" }));
  expect(await screen.findByRole("status", { name: "Fetch #2: under way" })).toBeTruthy();
  expect(started()).toHaveLength(1);
});

test("a fetch of metrics that does not start says why, with its plan", async () => {
  renderIt(<FetchMetrics mission="sweep-2" label="Fetch #2" inPlace />, { starts: false });

  fireEvent.click(await screen.findByRole("button", { name: "Fetch #2" }));

  const box = await screen.findByRole("dialog", { name: "Fetch #2" });
  expect(within(box).getByText("Did not start")).toBeTruthy();
  expect(within(box).getByText(/cluster does not answer/)).toBeTruthy();
  expect(within(box).getByRole("list", { name: "What it would do" })).toBeTruthy();
});

test("an action that confirms still asks: nothing starts until its plan is confirmed", async () => {
  const { started } = renderIt(
    <OperationInPlace kind="fetch" request={{ mission: "sweep-2", state: "all", checkpoints: "all", logs: true }} label="Fetch" />);

  fireEvent.click(await screen.findByRole("button", { name: "Fetch" }));

  const box = await screen.findByRole("dialog", { name: "Fetch" });
  expect(within(box).getByRole("list", { name: "What it would do" })).toBeTruthy();
  expect(started()).toHaveLength(0);
  fireEvent.click(within(box).getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(started()).toHaveLength(1));
});
