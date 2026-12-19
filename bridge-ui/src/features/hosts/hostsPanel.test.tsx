/** The Hosts tool window in the control room: hosts and their settings are shown without opening page tabs. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json } from "../../api/testing";
import { routeTree } from "../../app/router";
import { gpuSummary, hostText, jobsByLaunch } from "./HostsPanel";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const job = (more: Partial<Model<"JobUsageView">>): Model<"JobUsageView"> => ({
  job: "h1.1_0", name: null, state: "pending", waiting: null, gpus: 1, mission: null, node: null, experiment: null, ...more });
const gpu = (index: number, more: Partial<Model<"GpuUsageView">> = {}): Model<"GpuUsageView"> => ({
  index, uuid: `GPU-${index}`, memory_used_mib: 0, memory_total_mib: 16384, in_pool: true, held_by: null, mission: null, experiment: null,
  busy_outside: false, ...more });

const USAGE: Model<"HostUsageView"> = {
  warnings: ["the GPU pool names GPU 9, which is not there"], host: "box", scheduler: "host", gpu_pool: [0, 1], gpu_limit: 2, gpu_problem: null,
  gpus: [gpu(0, { memory_used_mib: 8192, held_by: "h1.2_0", mission: "sweep-1", experiment: "g/e/000" }), gpu(1, { busy_outside: true }), gpu(2, { in_pool: false })],
  jobs: [
    job({ job: "h1.2_1", mission: "sweep-1", node: "g", experiment: "g/e/001", waiting: "waiting for GPUs: needs 1; 0 free now" }),
    job({ job: "h1.2_0", mission: "sweep-1", node: "g", experiment: "g/e/000", state: "running" }),
  ],
};
const SETTINGS: Model<"SettingsView"> = {
  warnings: [], file: "/home/me/hosts.yaml", sha256: "s1", is_default: true, problem: null,
  entries: [{ path: "scheduler.builtin.gpus", editable: true, is_set: true, value: [0, 1], reason: null, example: null, command: null, default: null, unset_means: null }],
};

async function openPanel({ hosts = ["box", "cluster"] }: { hosts?: string[] } = {}) {
  const bridge = fakeBridge((url) => ({
    "/api/v1/meta": json({ naavik_version: "0.9", api_version: 1, repository: "/r" }),
    "/api/v1/hosts": json({ warnings: [], items: hosts.map((name) => ({ name, transport: "ssh", scheduler: "host", problem: name === "cluster" ? "hosts.cluster: bad" : null })) }),
    "/api/v1/hosts/box/usage": json(USAGE),
    "/api/v1/hosts/box/settings": json(SETTINGS),
  })[url.pathname] ?? json({ items: [], files: [], references: [], problems: [], warnings: [], next_cursor: null }));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/comparisons"] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  const stripe = await screen.findByRole("button", { name: "Hosts" });
  if (stripe.getAttribute("aria-pressed") !== "true") fireEvent.click(stripe);             // open as it was left, else now
  return { router, panel: within(await screen.findByRole("region", { name: "Hosts" })) };
}
const tabs = () => within(screen.getByRole("tablist", { name: "Pages" })).getAllByRole("tab").map((tab) => tab.textContent);

test("a host chosen is shown in the panel, and All hosts goes back; no tab opens", async () => {
  const { router, panel } = await openPanel();
  const list = within(await panel.findByRole("list", { name: "Hosts" }));
  expect(list.getByText("hosts.cluster: bad")).toBeTruthy();
  fireEvent.click(list.getByRole("link", { name: "box" }));

  const gpus = within(await panel.findByRole("list", { name: "GPUs" })).getAllByRole("listitem");
  expect(gpus.map((item) => item.textContent)).toEqual(["GPU 08.0 GiB / 16 GiBg/e/000", "GPU 10 B / 16 GiBbusy outside naavik", "GPU 20 B / 16 GiBfree, not in the pool"]);
  const jobs = within(panel.getByRole("list", { name: "Jobs of sweep-1" })).getAllByRole("listitem");
  expect(jobs.map((item) => within(item).getByRole("link").textContent)).toEqual(["g/e/000", "g/e/001"]);      // running first
  expect(within(jobs[1]!).getByText("waiting for GPUs: needs 1; 0 free now")).toBeTruthy();
  expect(panel.getByText(/experiments may use GPUs 0, 1, at most 2 at once/)).toBeTruthy();
  expect(router.state.location.pathname).toBe("/comparisons");
  expect(tabs()).toEqual(["Comparisons"]);

  fireEvent.click(panel.getByRole("button", { name: "All hosts" }));
  expect(await panel.findByRole("link", { name: "cluster" })).toBeTruthy();
});

test("the panel remembers the host it shows, until that host is gone", async () => {
  const first = await openPanel();
  fireEvent.click(await first.panel.findByRole("link", { name: "box" }));
  await first.panel.findByRole("list", { name: "GPUs" });
  cleanup();
  const again = await openPanel();
  expect(await again.panel.findByRole("list", { name: "GPUs" })).toBeTruthy();
  cleanup();
  const gone = await openPanel({ hosts: ["cluster"] });
  expect(await gone.panel.findByRole("link", { name: "cluster" })).toBeTruthy();
});

test("with Cmd or Ctrl held, a host and its settings open in tabs", async () => {
  const { router, panel } = await openPanel();
  fireEvent.click(await panel.findByRole("link", { name: "box" }), { ctrlKey: true });
  await waitFor(() => expect(router.state.location.pathname).toBe("/hosts/box"));
  fireEvent.click(panel.getByRole("link", { name: "Settings of box" }), { metaKey: true });
  await waitFor(() => expect(router.state.location.pathname).toBe("/hosts/box/settings"));
  expect(tabs()).toHaveLength(3);
  expect(panel.getByRole("list", { name: "Hosts" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("an experiment in a host's jobs opens its page", async () => {
  const { router, panel } = await openPanel();
  fireEvent.click(await panel.findByRole("link", { name: "box" }));
  fireEvent.click(await panel.findByRole("link", { name: "g/e/001" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/launches/sweep-1/experiments/g/e/001"));
});

test("settings open in a dialog, which asks before changes not saved are lost", async () => {
  const { router, panel } = await openPanel();
  fireEvent.click(await panel.findByRole("link", { name: "Settings of box" }));
  const dialog = await screen.findByRole("dialog", { name: "Settings of box" });
  const pool = await within(dialog).findByLabelText<HTMLInputElement>("GPU pool");
  expect(router.state.location.pathname).toBe("/comparisons");

  fireEvent.change(pool, { target: { value: "1" } });
  fireEvent.keyDown(pool, { key: "Escape" });
  const asks = await screen.findByRole("dialog", { name: "Unsaved changes" });
  fireEvent.click(within(asks).getByRole("button", { name: "Stay" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull());
  expect(within(dialog).getByLabelText<HTMLInputElement>("GPU pool").value).toBe("1");

  fireEvent.keyDown(pool, { key: "Escape" });
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Unsaved changes" })).getByRole("button", { name: "Leave" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("region", { name: "Hosts" })).toBeTruthy();                    // Escape left the panel open
});

test("warnings are folded into how many there are", async () => {
  const { panel } = await openPanel();
  fireEvent.click(await panel.findByRole("link", { name: "box" }));
  const folded = await panel.findByRole("button", { name: "1 warning" });
  expect(folded.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(folded);
  expect(folded.getAttribute("aria-expanded")).toBe("true");
  expect(panel.getByText("the GPU pool names GPU 9, which is not there")).toBeTruthy();
});

test("a host, its GPUs and its jobs are said in few words", () => {
  expect(hostText({ transport: "ssh", scheduler: "slurm" })).toBe("SSH · Slurm");
  expect(hostText({ transport: null, scheduler: null })).toBe("");
  expect(gpuSummary(USAGE.gpus!)).toBe("0 free · 1 yours · 1 busy outside naavik · 1 not in the pool");
  expect(gpuSummary([gpu(0), gpu(1)])).toBe("2 free");
  const jobs = [job({ job: "a", mission: "m1", waiting: "GPUs" }), job({ job: "b" }), job({ job: "c", mission: "m2", state: "running" }),
    job({ job: "d", mission: "m1", waiting: "a job" }), job({ job: "e", mission: "m1", waiting: "GPUs" })];
  expect(jobsByLaunch(jobs).map(({ launch, jobs: of }) => [launch, of.map((each) => each.job)]))
    .toEqual([["m2", ["c"]], ["m1", ["a", "e", "d"]], [null, ["b"]]]);                     // those waiting for one thing together
});
