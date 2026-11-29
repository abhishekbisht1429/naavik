import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import type { Mission } from "../missionFiles/draft";
import { latestOfEach, picksOf } from "./Checkpoints";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const SOURCE = "train-20261129T090000Z-0123456789ab";
const ANALYSIS = "configs/analysis.yaml";

function checkpoint(iteration: number | null): Model<"CheckpointView"> {
  return { path: `/runs/iteration_${String(iteration)}`, iteration, total_iterations: 4, created_at: null };
}

const LISTED: Model<"MissionCheckpointsView"> = {
  warnings: [],
  mission: SOURCE,
  where: "on cluster (read-only)",
  experiments: [
    { experiment: "cpu/seeds/000", variant: [], checkpoints: [checkpoint(2), checkpoint(4)] },
    { experiment: "cpu/seeds/001", variant: [], checkpoints: [checkpoint(null)] },
    { experiment: "cpu/seeds/002", variant: [], checkpoints: [] },
  ],
};

test("picks become each experiment's iterations, in order; the latest of each is the newest it has", () => {
  expect(picksOf(new Set(["4@cpu/seeds/000", "2@cpu/seeds/000", "2@a@b"]))).toEqual({ "cpu/seeds/000": [2, 4], "a@b": [2] });
  expect([...latestOfEach(LISTED)]).toEqual(["4@cpu/seeds/000"]);
});

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url, sent)));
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

const DRAFT: Mission = {
  format_version: 1,
  name: "analysis",
  project_file: "naavik-project.yaml",
  base: { config_file: ANALYSIS },
  jobs: { analysis: { recipes: [{ name: "at-2", from_mission: { id: SOURCE, experiments: ["cpu/seeds/000"], checkpoint: [2] } }] } },
};

test("an analysis of picked checkpoints opens in the builder, each experiment naming what it analyses", async () => {
  const picks = encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }));
  const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}`, (url, sent) => {
    if (url.pathname === "/api/v1/mission-draft/analysis") return json(DRAFT);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") {
      const mission = (sent.body as { mission: Mission }).mission;
      const analysed = JSON.stringify(mission).includes("from_mission");
      return json({
        warnings: [],
        experiments: analysed
          ? [{ name: "analysis/at-2/000", group: "analysis", experiment: "at-2", variant: [], config_file: null,
               source: { mission: SOURCE, experiment: "cpu/seeds/000", iteration: 2, checkpoint: "/runs/iteration_2" } }]
          : [],
        problems: [],
      });
    }
    return undefined;
  });
  const analysed = await screen.findByLabelText("Checkpoints analysed");
  expect(within(analysed).getByText(SOURCE)).toBeTruthy();
  expect(within(analysed).getByText(/cpu\/seeds\/000 · checkpoint 2/)).toBeTruthy();
  const table = await screen.findByRole("table", { name: "Experiments" });
  expect(await within(table).findByText("cpu/seeds/000 @ 2")).toBeTruthy();
  const asked = bridge.sent.find((item) => item.url.pathname === "/api/v1/mission-draft/analysis");
  expect(asked?.body).toEqual({ session_file: ANALYSIS, mission: SOURCE, picks: { "cpu/seeds/000": [2] } });

  fireEvent.click(within(analysed).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByLabelText("Checkpoints analysed")).toBeNull());
  await waitFor(() => {
    const last = bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").at(-1);
    expect(JSON.stringify(last?.body)).not.toContain("from_mission");
  }, { timeout: 3000 });
});

test("picked checkpoints that cannot be read are said, not guessed", async () => {
  for (const picks of ["nope", encodeURIComponent('{"cpu/seeds/000":[1.5]}'), encodeURIComponent("{}")]) {
    const bridge = renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}`, () => undefined);
    expect(await screen.findByText("The picked checkpoints cannot be read")).toBeTruthy();
    expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/mission-draft/analysis")).toBe(false);
    cleanup();
  }
});

function renderAnalysis(host: string, listed: string[]) {
  const picks = encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }));
  return renderAt(`/mission-files/new?from=${ANALYSIS}&analyse=${SOURCE}&picks=${picks}&host=${host}`, (url) => {
    if (url.pathname === "/api/v1/mission-draft/analysis") return json(DRAFT);
    if (url.pathname === `/api/v1/session-addresses/${ANALYSIS}`) return json({ path: ANALYSIS, places: [] });
    if (url.pathname === "/api/v1/hosts") {
      return json({ warnings: [], items: listed.map((name) => ({ name, transport: "local", scheduler: "host", problem: null })) });
    }
    if (url.pathname === "/api/v1/mission-files/preview") return json({ warnings: [], experiments: [], problems: [] });
    return undefined;
  });
}

function previewedFor(bridge: ReturnType<typeof renderAt>): (string | null | undefined)[] {
  return bridge.sent
    .filter((item) => item.url.pathname === "/api/v1/mission-files/preview")
    .map((item) => (item.body as { host?: string | null }).host);
}

test("an analysis is previewed first for the host its mission was launched with, and can be changed", async () => {
  const bridge = renderAnalysis("cluster", ["workstation", "cluster"]);
  const select = await screen.findByRole("combobox", { name: "Previewed for host" });
  await waitFor(() => expect(select).toHaveProperty("value", "cluster"));
  await waitFor(() => expect(previewedFor(bridge).at(-1)).toBe("cluster"), { timeout: 3000 });
  fireEvent.click(select);
  // The dropdown is still opening (hidden) when it is clicked.
  fireEvent.click(await screen.findByRole("option", { name: "workstation", hidden: true }));
  await waitFor(() => expect(previewedFor(bridge).at(-1)).toBe("workstation"), { timeout: 3000 });
});

test("a launch host the hosts file no longer lists is said, and the default host used", async () => {
  const bridge = renderAnalysis("gone", ["cluster"]);
  expect(await screen.findByText(/which the hosts file no longer lists/)).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Previewed for host" })).toHaveProperty("value", "");
  await waitFor(() => expect(previewedFor(bridge).length).toBeGreaterThan(0), { timeout: 3000 });
  expect(previewedFor(bridge).every((host) => host === null || host === undefined)).toBe(true);
});
