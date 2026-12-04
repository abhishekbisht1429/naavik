/** A mission's page while its launch has not recorded its end. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { routeTree } from "../../app/router";

afterEach(cleanup);

const experiment = { name: "run/seeds/000", values: "", variant: null, state: "not submitted yet", detail: "", attempt: 1,
                     live: false, in_queue: false, waiting: null, config_file: null, blocked_by: null };

function open(state: string, launch_notice: string | null) {
  const mission = { mission: "m1", created: null, host: null, launched_with_host: null, batch_dir: null, description: null,
                    experiment_count: 1, status: "submitting", error: null, origin: "local", submitted_from: null, now: null,
                    state, active: null, experiment_states: null, problem: null, launch_notice, attempts: [], campaign: null };
  const bridge = fakeBridge((url: URL) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/missions/m1") {
      return json({ warnings: [], mission, host: { transport: "local", name: "here" }, problem: null, experiments: [experiment], steps: [] });
    }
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
}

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
