import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const MISSION = "train-20261129T090000Z-0123456789ab";
const RUN = "01JDX0000000000000000000AB";

/** The browser's notifications, kept: permission given when asked. */
const shown: { title: string; body?: string }[] = [];
class FakeNotification {
  static permission: NotificationPermission = "default";
  static requestPermission = vi.fn(async () => (FakeNotification.permission = "granted"));
  onclick: (() => void) | null = null;
  constructor(title: string, options?: NotificationOptions) {
    shown.push({ title, body: options?.body });
  }
}

beforeEach(() => {
  shown.length = 0;
  FakeNotification.permission = "default";
  localStorage.clear();
  vi.stubGlobal("Notification", FakeNotification);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function missionStatus(status: string, active: boolean) {
  return {
    warnings: [],
    mission: { mission: MISSION, created: null, host: null, launched_with_host: null, batch_dir: null, description: null,
               experiment_count: 1, status, error: null, origin: "local", submitted_from: null, now: null,
               problem: null, attempts: [] },
    host: { transport: "local", name: "this-machine" },
    problem: null,
    experiments: [{ name: "run/seeds/000", values: "", variant: null, settings: [], state: active ? "running" : "completed", detail: "",
                    attempt: 1, live: active, in_queue: active, waiting: null, config_file: null, blocked_by: null }],
    steps: [],
  };
}

const HOURS: Model<"MissionGpuHoursView"> = {
  warnings: [],
  mission: MISSION, gpu_hours: 6.5, experiments_with_runs: 1, experiment_count: 2, registry: "/home/me/.local/share/naavik/runs",
  runs: [{ run_id: RUN, experiment: "run/seeds/000", attempt: 2, gpus: 2, state: "running", gpu_hours: 6.5, open_ended: true }],
};

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === `/api/v1/missions/${MISSION}/gpu-hours`) return json(HOURS);
    return answer(url, sent);
  });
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
  return { bridge, router };
}

test("a mission's page shows its GPU time, what is not synced, and its disk use when asked", async () => {
  const { bridge } = renderAt(`/launches/${MISSION}`, (url) => {
    if (url.pathname === `/api/v1/missions/${MISSION}`) return json(missionStatus("completed", false));
    if (url.pathname === `/api/v1/missions/${MISSION}/disk-use`) {
      return json({ warnings: [], mission: MISSION, host: "this-machine", batch_dir: "/scratch/m", kib: 3 * 1024 * 1024, problem: null,
                    experiments: [{ experiment: "run/seeds/000", kib: 2 * 1024 * 1024 }, { experiment: "run/seeds/001", kib: 512 }] });
    }
    return undefined;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Usage" }));
  const hours = await screen.findByRole("table", { name: "GPU time" });
  expect(within(hours).getByText("6.50 (so far: running)")).toBeTruthy();
  expect(within(hours).getByRole("link", { name: RUN }).getAttribute("href")).toBe(`/launches/${MISSION}/runs/${RUN}`);
  expect(screen.getByText("6.50 GPU-hours")).toBeTruthy();
  expect(screen.getByText("1 experiment has no run here")).toBeTruthy();

  expect(bridge.asked.some((url) => url.pathname.endsWith("/disk-use"))).toBe(false);       // read on the host only when asked
  fireEvent.click(screen.getByRole("button", { name: "Measure disk use" }));
  const disk = await screen.findByRole("table", { name: "Disk use" });
  expect(within(disk).getByText("2.0 GiB")).toBeTruthy();
  expect(within(disk).getByText("512 KiB")).toBeTruthy();
  expect(screen.getByText("3.0 GiB")).toBeTruthy();
});

test("a mission whose directory is gone says so", async () => {
  renderAt(`/launches/${MISSION}`, (url) => {
    if (url.pathname === `/api/v1/missions/${MISSION}`) return json(missionStatus("completed", false));
    if (url.pathname === `/api/v1/missions/${MISSION}/disk-use`) {
      return json({ warnings: [], mission: MISSION, host: "this-machine", batch_dir: "/scratch/m", kib: null, experiments: [],
                    problem: "/scratch/m is not on this-machine" });
    }
    return undefined;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Usage" }));
  fireEvent.click(await screen.findByRole("button", { name: "Measure disk use" }));
  expect(await screen.findByText("/scratch/m is not on this-machine")).toBeTruthy();
});

test("a watched mission's status change is notified on any page, and watching is kept in the browser", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let status = "running";
  const { router } = renderAt(`/launches/${MISSION}`, (url) =>
    url.pathname === `/api/v1/missions/${MISSION}` ? json(missionStatus(status, status === "running")) : undefined,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Notify me" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Notifying" }).getAttribute("aria-pressed")).toBe("true"));
  expect(FakeNotification.requestPermission).toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem("naavik.notify-missions") ?? "[]")).toEqual([MISSION]);

  await act(() => router.navigate({ to: "/annotations" }));        // still watched on another page
  status = "completed";
  await act(() => vi.advanceTimersByTimeAsync(11_000));
  await waitFor(() => expect(shown).toEqual([{ title: `${MISSION}: completed`, body: "was running" }]));
});

test("a browser that blocks notifications cannot be asked to notify", async () => {
  FakeNotification.permission = "denied";
  renderAt(`/launches/${MISSION}`, (url) =>
    url.pathname === `/api/v1/missions/${MISSION}` ? json(missionStatus("running", false)) : undefined,
  );
  expect((await screen.findByRole("button", { name: "Notify me" })).hasAttribute("disabled")).toBe(true);
});
