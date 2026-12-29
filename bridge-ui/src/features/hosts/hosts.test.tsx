import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json } from "../../api/testing";
import { routeTree } from "../../app/router";
import { memoryText, poolText } from "./HostsPage";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

const USAGE: Model<"HostUsageView"> = {
  warnings: [],
  host: "gpu-box",
  scheduler: "host",
  gpu_pool: [0, 1],
  gpu_limit: 2,
  gpu_problem: null,
  gpus: [
    { index: 0, uuid: "GPU-a", memory_used_mib: 8000, memory_total_mib: 16000, in_pool: true, held_by: "h1.2_0",
      mission: "sweep-1", experiment: "g/e/000", busy_outside: false },
    { index: 1, uuid: "GPU-b", memory_used_mib: 4000, memory_total_mib: 16000, in_pool: true, held_by: null,
      mission: null, experiment: null, busy_outside: true },
    { index: 2, uuid: "GPU-c", memory_used_mib: 0, memory_total_mib: 16000, in_pool: false, held_by: null,
      mission: null, experiment: null, busy_outside: false },
  ],
  jobs: [
    { job: "h1.2_0", name: "sweep-1.group-g", state: "running", waiting: null, gpus: 1, mission: "sweep-1",
      node: "group-g", experiment: "g/e/000" },
    { job: "h1.2_1", name: "sweep-1.group-g", state: "pending", gpus: 1, mission: "sweep-1", node: "group-g",
      experiment: "g/e/001", waiting: "waiting for GPUs: needs 1; 0 free now (limit 2)" },
    { job: "h9.9_0", name: "other.group-x", state: "pending", waiting: null, gpus: null, mission: null, node: null,
      experiment: null },
  ],
};

function renderAt(path: string, answer: (url: URL) => Response | undefined) {
  const bridge = fakeBridge((url) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url)));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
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

test("the hosts are listed with how each is reached, and link to their page", async () => {
  renderAt("/hosts", (url) =>
    url.pathname === "/api/v1/hosts"
      ? json({ warnings: [], items: [{ name: "gpu-box", transport: "ssh", scheduler: "host", problem: null },
                                     { name: "broken", transport: null, scheduler: null, problem: "hosts.broken: bad" }] })
      : undefined,
  );
  const table = await screen.findByRole("table", { name: "Hosts" });
  expect(within(table).getByRole("link", { name: "gpu-box" }).getAttribute("href")).toBe("/hosts/gpu-box");
  expect(within(table).getByText("hosts.broken: bad")).toBeTruthy();
});

test("a host's page shows who holds each GPU, what is busy outside naavik, and why jobs wait", async () => {
  const bridge = renderAt("/hosts/gpu-box", (url) => (url.pathname === "/api/v1/hosts/gpu-box/usage" ? json(USAGE) : undefined));
  const gpus = await screen.findByRole("table", { name: "GPUs" });
  expect(within(gpus).getByRole("link", { name: "g/e/000" }).getAttribute("href")).toBe("/launches/sweep-1/experiments/g/e/000");
  expect(within(gpus).getByText("busy outside naavik")).toBeTruthy();
  expect(within(gpus).getByText("not in the pool")).toBeTruthy();
  expect(within(gpus).getByText("8000 / 16000 MiB")).toBeTruthy();
  const jobs = screen.getByRole("table", { name: "Your jobs" });
  expect(within(jobs).getByText("waiting for GPUs: needs 1; 0 free now (limit 2)")).toBeTruthy();
  expect(within(jobs).getByText("other.group-x")).toBeTruthy();                // no receipt here: its job name
  expect(screen.getByText(/experiments may use GPUs 0, 1, at most 2 at once/)).toBeTruthy();
  expect(bridge.asked.some((url) => url.pathname === "/api/v1/hosts/gpu-box/usage")).toBe(true);
});

test("a host whose scheduler lists no GPUs shows its jobs only, and one whose GPUs failed says why", async () => {
  renderAt("/hosts/cluster", (url) =>
    url.pathname === "/api/v1/hosts/cluster/usage"
      ? json({ ...USAGE, host: "cluster", scheduler: "slurm", gpus: null, gpu_pool: null, gpu_limit: null, jobs: [] })
      : undefined,
  );
  expect(await screen.findByText("None queued or running.")).toBeTruthy();
  expect(screen.queryByRole("table", { name: "GPUs" })).toBeNull();
  cleanup();
  renderAt("/hosts/box", (url) =>
    url.pathname === "/api/v1/hosts/box/usage" ? json({ ...USAGE, gpus: [], gpu_problem: "nvidia-smi failed: no devices" }) : undefined,
  );
  expect(await screen.findByText("nvidia-smi failed: no devices")).toBeTruthy();
});

test("memory and the pool are said in words", () => {
  expect(memoryText({ memory_used_mib: null, memory_total_mib: 10 })).toBe("memory unknown");
  expect(poolText({ gpu_pool: null, gpu_limit: null })).toBe("every GPU");
  expect(poolText({ gpu_pool: null, gpu_limit: 3 })).toBe("every GPU, at most 3 at once");
});
