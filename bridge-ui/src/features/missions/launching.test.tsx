/** A mission's page while its launch has not recorded its end. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { event, fakeBridge, json, message } from "../../api/testing";
import { routeTree } from "../../app/router";

afterEach(cleanup);

const experiment = { name: "run/seeds/000", values: "", variant: null, state: "not submitted yet", detail: "", attempt: 1,
                     live: false, in_queue: false, waiting: null, config_file: null, blocked_by: null, log: null };
const setup = { ...experiment, name: "setup", state: "running on login", log: "logs/setup/login.out" };

/** A stream left open: a closed one is asked again. */
function followed(events: ReturnType<typeof event>[]): Response {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(message("events", "1", { events, reset: false })));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function open(state: string, launch_notice: string | null, events: ReturnType<typeof event>[] = []) {
  const mission = { mission: "m1", created: null, host: null, launched_with_host: null, batch_dir: null, description: null,
                    experiment_count: 1, status: "submitting", error: null, origin: "local", submitted_from: null, now: null,
                    state, active: null, experiment_states: null, problem: null, launch_notice, attempts: [], campaign: null };
  const bridge = fakeBridge((url: URL) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/missions/m1") {
      return json({ warnings: [], mission, host: { transport: "local", name: "here" }, problem: null, experiments: [experiment], steps: [setup] });
    }
    if (url.pathname === "/api/v1/missions/m1/events") {
      const types = url.searchParams.get("types") ?? "";
      return followed(types.startsWith("mission.launch_") ? events : []);
    }
    if (url.pathname.endsWith("/experiments/setup/output")) return followed([]);
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/missions/m1"] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return bridge;
}

const LINES = [event("mission.launch_progress", 1, { text: "staging commit abc" }),
               event("mission.launch_progress", 2, { text: "building the environment" })];

test("while it is launching it says so, and its experiments are not pending", async () => {
  open("launching", null);
  expect(await screen.findByText("launching")).toBeTruthy();
  expect(screen.getByText("not submitted yet")).toBeTruthy();
  expect(screen.queryByText(/interrupted/)).toBeNull();
});

test("an interrupted launch says where it was and what to do", async () => {
  open("submit_interrupted", "It was at setup.\nlaunch it again as a new mission.");
  expect(await screen.findByText("Its launch was interrupted")).toBeTruthy();
  expect(screen.getByText(/It was at setup/)).toBeTruthy();
});

test("one that cannot be told is not called interrupted", async () => {
  open("launching_or_interrupted", "That cannot be told from here.");
  expect(await screen.findByText("Its launch may have been interrupted")).toBeTruthy();
  expect(screen.getByText("launching or interrupted")).toBeTruthy();
});

test("while it launches, its lines show", async () => {
  open("launching", null, LINES);
  expect(await screen.findByText("building the environment")).toBeTruthy();
});

test("a launch that ended is folded, and shows why it failed when opened", async () => {
  open("submit_failed", null, [...LINES, event("mission.launch_ended", 3, { status: "failed", error: "pip broke" })]);
  fireEvent.click(await screen.findByRole("button", { name: "Show", expanded: false }));
  expect(screen.getByText("staging commit abc")).toBeTruthy();
  expect(screen.getByText("pip broke")).toBeTruthy();
});

test("a launch from before missions recorded it has no section", async () => {
  open("succeeded", null);
  expect(await screen.findByText("Experiments")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Launch" })).toBeNull();
  const setupHeading = screen.getByText("Setup steps");
  const experimentsHeading = screen.getByText("Experiments");
  expect(setupHeading.compareDocumentPosition(experimentsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a step's output opens on the page", async () => {
  const bridge = open("launching", null);
  fireEvent.click(await screen.findByRole("button", { name: "Output of setup" }));
  await waitFor(() => expect(bridge.asked.some((url) => url.pathname === "/api/v1/missions/m1/experiments/setup/output")).toBe(true));
});
