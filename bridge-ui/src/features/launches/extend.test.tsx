import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { afterOf, withAfter } from "../missions/draft";
import { resultLines } from "../operations/describe";
import { overrideLines } from "./Extend";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const MISSION = "train-20261129T090000Z-0123456789ab";
const FIRST = "train-20261128T090000Z-0123456789ab";
const NEXT = "eval-20261129T100000Z-0123456789ab";

function experiment(name: string, state: string) {
  return { name, values: "", variant: null, settings: [], state, detail: "", attempt: 1, live: false, in_queue: false, waiting: null,
           config_file: null, blocked_by: null };
}

const STATUS = {
  warnings: [],
  mission: { mission: MISSION, created: null, host: null, launched_with_host: null, batch_dir: null, description: null,
             experiment_count: 2, status: "submitted", error: null, origin: "local", submitted_from: null, now: null,
             problem: null, attempts: [] },
  host: { transport: "local", name: "this-machine" },
  problem: null,
  experiments: [experiment("run/seeds/000", "done"), experiment("run/seeds/001", "failed (exit 1)")],
  steps: [],
};

const SUMMARY = {
  kind: "extend", mission: MISSION, attempt: 2, would_do: ["attempt 2", "run/seeds/000 from iteration 40"],
  chosen: [{ task: "run/seeds/000", state: "done", checkpoint: "/m/ck/40", iteration: 40, max_iterations: 80 }],
  skipped: [], overrides: ["session_config.max_iterations=80"],
};

function renderMission(chain: Model<"MissionChainView"> | null) {
  const bridge = fakeBridge((url: URL, sent: Sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    if (url.pathname === `/api/v1/missions/${MISSION}`) return json(STATUS);
    if (url.pathname === `/api/v1/missions/${MISSION}/chain` && chain) return json(chain);
    if (url.pathname === "/api/v1/operations/extend/prepare" && sent.method === "POST") {
      return json({ prepared: "p1", kind: "extend", mission: MISSION, expires: "2026-11-29T10:10:00Z", summary: SUMMARY, warnings: [] });
    }
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/launches/${MISSION}`] }) });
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

test("extending asks for overrides and offers only finished experiments", async () => {
  const bridge = renderMission(null);
  fireEvent.click(await screen.findByText("More actions", { selector: "summary" }));
  fireEvent.click(await screen.findByRole("button", { name: "Extend…" }));
  const form = await screen.findByRole("dialog", { name: "Extend finished experiments" });
  const extend = within(form).getByRole("button", { name: "Extend" });
  expect((extend as HTMLButtonElement).disabled).toBe(true);                 // no override yet

  fireEvent.click(within(form).getByLabelText(/^Experiments/));
  const options = (await screen.findAllByRole("option", { hidden: true })).map((option) => option.textContent);
  expect(options).toEqual(["run/seeds/000"]);                                // the failed one is resume's

  fireEvent.change(within(form).getByLabelText(/^Overrides/), {
    target: { value: "session_config.max_iterations=80\n\n  optimizer:optimizer.kwargs.lr=1e-4 \n" },
  });
  expect((extend as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(extend);
  await screen.findByText("run/seeds/000 from iteration 40");
  const asked = bridge.sent.find((item) => item.url.pathname === "/api/v1/operations/extend/prepare");
  expect(asked?.body).toEqual({
    mission: MISSION, overrides: ["session_config.max_iterations=80", "optimizer:optimizer.kwargs.lr=1e-4"], experiments: null,
  });
  expect(screen.queryByText("Runs after")).toBeNull();                       // no chain here (404)
});

test("a mission's page says what it runs after and what runs after it, linked", async () => {
  renderMission({ mission: MISSION, after: [{ mission: FIRST, jobs: ["123", "124"] }], runs_after_it: [NEXT] });
  fireEvent.click(await screen.findByRole("button", { name: "Launch dependencies", expanded: false }));
  expect((await screen.findByRole("link", { name: FIRST })).getAttribute("href")).toBe(`/launches/${FIRST}`);
  expect(screen.getByText("(launched waiting for 2 of their jobs)")).toBeTruthy();
  expect(screen.getByText("Runs after it")).toBeTruthy();
  expect(screen.getByRole("link", { name: NEXT }).getAttribute("href")).toBe(`/launches/${NEXT}`);
});

test("an extension's result says what it extended and with what", () => {
  expect(resultLines({ kind: "extend", attempt: 2, experiments: ["a", "b"], overrides: ["x=1", "y=2"] })).toEqual([
    "attempt 2: 2 experiments extended with x=1 y=2",
  ]);
});

test("overrides are one a line; a mission file's after is set and removed whole", () => {
  expect(overrideLines(" a=1 \n\n b:c=2\n")).toEqual(["a=1", "b:c=2"]);
  expect(overrideLines("  \n")).toEqual([]);
  const mission = { name: "m", jobs: {} };
  expect(afterOf(mission)).toEqual([]);
  const chained = withAfter(mission, [FIRST, NEXT]);
  expect(chained).toEqual({ name: "m", jobs: {}, after: [FIRST, NEXT] });
  expect(afterOf(chained)).toEqual([FIRST, NEXT]);
  expect(withAfter(chained, [])).toEqual(mission);
  expect(afterOf({ after: [FIRST, 3, null] })).toEqual([FIRST]);
});
