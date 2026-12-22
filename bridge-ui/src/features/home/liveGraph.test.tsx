/** Home's graph says each launch as last observed: while a view shows it, the bridge's observer asks the hosts about
 * the launches not yet ended, and the graph is read again as soon as one answers, so a launch that ended is drawn so
 * without its page being opened. */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { event, fakeBridge, json, liveEventStream, message } from "../../api/testing";
import type { Graph, GraphNode } from "../../ui/graphs";
import { useLiveGraph } from "./liveGraph";

afterEach(cleanup);

const graphOf = (state: string): Graph => ({ kinds: ["launch"], relations: [], problems: [], edges: [],
  nodes: [{ id: "launch:sweep-1", kind: "launch", label: "sweep-1", data: { type: "launch", mission: "sweep-1", state } } as unknown as GraphNode] });

function Shown() {
  const graph = useLiveGraph();
  const launch = graph.data?.nodes[0];
  return <p>{launch ? `sweep-1 ${(launch.data as { state: string }).state}` : "reading"}</p>;
}

test("a shown graph has the hosts asked, and is read again as one answers: a launch that ended is drawn so", async () => {
  let state = "running";
  const stream = liveEventStream();
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/graphs/file-and-launch") return json(graphOf(state));
    if (url.pathname === "/api/v1/launch-states/events") return stream.response;
    return undefined;
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
        <Shown />
      </BridgeProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("sweep-1 running")).toBeTruthy();
  expect(bridge.asked.some((url) => url.pathname === "/api/v1/launch-states/events")).toBe(true);
  // The host says the launch ended (the bridge keeps it); the graph says it at once, not at its next reading.
  state = "completed";
  stream.send(message("events", "c1", { events: [event("launch.states_observed", 1, { host: "box", missions: ["sweep-1"], problem: null })], reset: false }));
  expect(await screen.findByText("sweep-1 completed")).toBeTruthy();
});
