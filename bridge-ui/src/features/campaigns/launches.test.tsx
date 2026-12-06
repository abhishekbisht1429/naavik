/** A campaign's launches: at once as recorded, then as their hosts answer. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { json } from "../../api/testing";
import { routeTree } from "../../app/router";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const launch = (mission: string, more: object = {}) => ({
  mission, status: "submitted", created: new Date(Date.now() - 3 * 3600_000).toISOString(), host: null, launched_with_host: "box",
  batch_dir: null, description: null, experiment_count: 2, error: null, origin: "local", submitted_from: null, now: null, problem: null,
  attempts: [], campaign: "vit", source_missions: [], state: null, active: null, experiment_states: null, ...more,
});
const IDS = ["a", "b", "c"];
const LIVE = [
  launch("a", { state: "running", active: true, experiment_states: { running: 1, done: 1 } }),
  launch("b", { state: "failed", active: false, experiment_states: { failed: 2 } }),
  launch("c", { problem: "cannot read box: no route" }),
];

async function openLaunches(live: () => Promise<Response>, globalRows?: ReturnType<typeof launch>[]) {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
    void init;
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/campaigns/vit") {
      return json({ name: "vit", description: "", folder: "campaigns/vit", missions: [], sessions: [], shared_components: [], other_files: [], problem: null });
    }
    if (url.pathname === "/api/v1/missions") {
      return url.searchParams.get("live") ? live() : json({ items: globalRows ?? IDS.map((id) => launch(id)), next_cursor: null, warnings: [], unreachable_hosts: [] });
    }
    return json({ items: [], files: [], references: [], warnings: [], next_cursor: null });
  }) as typeof fetch;
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/campaigns/vit"] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  if (globalRows) {
    const right = await screen.findByRole("navigation", { name: "right tool windows" });
    fireEvent.click(within(right).getByRole("button", { name: "Launches" }));
  } else {
    fireEvent.click(await screen.findByRole("tab", { name: "Launches" }));
  }
}

test("those running are apart from those that are not, each with its state, experiments and time", async () => {
  await openLaunches(async () => json({ items: LIVE, next_cursor: null, warnings: [], unreachable_hosts: [] }));
  const running = await screen.findByRole("table", { name: "Running or queued" });
  expect(within(running).getByRole("link", { name: "a" })).toBeTruthy();
  expect(within(running).getByText("1 running, 1 done")).toBeTruthy();
  expect(within(running).getByText("3 hours ago")).toBeTruthy();
  const ended = screen.getByRole("table", { name: "Not running" });
  expect(within(ended).getByRole("link", { name: "b" })).toBeTruthy();
  expect(within(ended).getByText("failed")).toBeTruthy();
  const unknown = screen.getByRole("table", { name: "State not known" });
  expect(within(unknown).getByText("not known")).toBeTruthy();
});

test("the launches show before their hosts answer", async () => {
  await openLaunches(() => new Promise<Response>(() => {}));
  const table = await screen.findByRole("table", { name: "State not known" });
  expect(within(table).getAllByText("asking its host…")).toHaveLength(3);
});

test("states that cannot be read leave the launches", async () => {
  await openLaunches(async () => json({ code: "failed", message: "no hosts file", problems: [] }, 400));
  expect(await screen.findByText("no hosts file")).toBeTruthy();
  expect(screen.getByRole("link", { name: "a" })).toBeTruthy();
});

test("a launch still submitting is launching, apart from the ended, before and after its host answers", async () => {
  const launching = launch("a", { status: "submitting", state: "launching", active: true });
  await openLaunches(async () => json({ items: [launching], next_cursor: null, warnings: [], unreachable_hosts: [] }));
  const running = await screen.findByRole("table", { name: "Running or queued" });
  expect(within(running).getByText("launching")).toBeTruthy();
});

test("the right panel groups launches by state first and then by mission", async () => {
  const current = launch("demo-20261204T110000Z-0123456789ab");
  const alsoRunning = launch("demo-20261204T103000Z-0123456789ac");
  const failed = launch("demo-20261204T100000Z-abcdef012345");
  const completed = launch("demo-20261204T090000Z-abcdef012346");
  const other = launch("other-20261204T100000Z-abcdef012345");
  await openLaunches(async () => json({
    items: [
      { ...current, active: true, state: "running" },
      { ...alsoRunning, active: true, state: "running" },
      { ...failed, active: false, state: "failed" },
      { ...completed, active: false, state: "succeeded" },
      other,
    ],
    next_cursor: null, warnings: [], unreachable_hosts: [],
  }), [current, alsoRunning, failed, completed, other]);

  const panel = within(await screen.findByRole("region", { name: "Launches" }));
  const running = within(await panel.findByRole("region", { name: "Running (2)" }));
  for (const name of ["Failed (1)", "Completed (1)", "State not known (1)"]) {
    fireEvent.click(panel.getByRole("button", { name, expanded: false }));
  }
  const failures = within(panel.getByRole("region", { name: "Failed (1)" }));
  const finished = within(panel.getByRole("region", { name: "Completed (1)" }));
  const unknown = within(panel.getByRole("region", { name: "State not known (1)" }));
  expect(unknown.getByRole("button", { name: /^other \(1\)/ })).toBeTruthy();
  fireEvent.click(running.getByRole("button", { name: /^demo \(2\)/ }));
  fireEvent.click(failures.getByRole("button", { name: /^demo \(1\)/ }));
  fireEvent.click(finished.getByRole("button", { name: /^demo \(1\)/ }));
  expect((await running.findByRole("link", { name: current.mission })).getAttribute("href")).toBe(`/missions/${current.mission}`);
  expect(await running.findByRole("link", { name: alsoRunning.mission })).toBeTruthy();
  expect(await failures.findByRole("link", { name: failed.mission })).toBeTruthy();
  expect(await finished.findByRole("link", { name: completed.mission })).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Running (2)", expanded: true }));
  expect(panel.getByRole("button", { name: "Running (2)", expanded: false })).toBeTruthy();
  expect(panel.queryByRole("link", { name: current.mission })).toBeNull();
  expect(failures.getByRole("link", { name: failed.mission })).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Running (2)", expanded: false }));
  expect(await running.findByRole("link", { name: current.mission })).toBeTruthy();
});

test("an expanded group stays open as host status updates its count", async () => {
  const current = launch("a");
  const other = launch("b");
  let answer!: (response: Response) => void;
  const hostStatus = new Promise<Response>((resolve) => { answer = resolve; });
  await openLaunches(() => hostStatus, [current, other]);
  const panel = within(await screen.findByRole("region", { name: "Launches" }));
  const unknown = await panel.findByRole("button", { name: "State not known (2)", expanded: false });
  fireEvent.click(unknown);
  answer(json({ items: [{ ...current, state: "running", active: true }, other], next_cursor: null, warnings: [], unreachable_hosts: [] }));
  expect(await panel.findByRole("button", { name: "State not known (1)", expanded: true })).toBeTruthy();
  expect(panel.getByRole("button", { name: "Running (1)", expanded: true })).toBeTruthy();
});
