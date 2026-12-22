import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../../api/client";
import { BridgeProvider } from "../../../api/hooks";
import type { Model } from "../../../api/models";
import { fakeBridge, json, liveEventStream } from "../../../api/testing";
import { routeTree } from "../../../app/router";
import { FIRST, overviewAnswer, SECOND } from "./overviewTesting";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const PATH = "campaigns/vit/missions/sweep.yaml";
const MISSION = { name: "sweep", base: { config_file: "configs/train.yaml" }, jobs: { train: { recipes: [{ name: "lr" }] } } };
const FILE: Model<"MissionFileView"> = { path: PATH, sha256: "s", text: "name: sweep\n", mission: MISSION, version: "v2", generated_from: null };

function launch(id: string, created: string): Model<"Mission"> {
  return {
    mission: id, created, host: { transport: "ssh", name: "cluster" }, launched_with_host: "cluster",
    batch_dir: `/scratch/${id}`, description: null, experiment_count: 4, status: "submitted", error: null,
    origin: "local", submitted_from: null, state: null, active: null, experiment_states: null, now: null,
    problem: null, observed_at: null, state_is_final: false, launch_notice: null, attempts: [], campaign: "vit", launched_file: PATH,
    file_now: PATH, mission_file_version: "v2", one_session_file: null, session_values: null, source_missions: [], trained_from: [],
  };
}

function renderAt(path: string, overview: (url: URL) => Model<"MissionOverviewView"> = () => overviewAnswer()) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === `/api/v1/mission-files/${PATH}`) return json(FILE);
    if (url.pathname === "/api/v1/launch-states/events") return liveEventStream().response;
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/missions/overview") return json(overview(url));
    if (url.pathname === "/api/v1/missions") {
      return json({ items: [launch(SECOND, "2026-12-05T09:00:00Z"), launch(FIRST, "2026-12-01T09:00:00Z")], next_cursor: null, unreachable_hosts: [] });
    }
    return undefined;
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
  return { ...bridge, router };
}

const overviewAsked = (asked: URL[]) => asked.filter((url) => url.pathname === "/api/v1/missions/overview");

test("a launched mission opens on how its launches went: in short, by launch, on its ring, its best selected", async () => {
  renderAt(`/missions/${PATH}`);

  expect((await screen.findByRole("tab", { name: "Overview" })).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "Launches" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Mission file" })).toBeTruthy();
  const short = await screen.findByLabelText("The mission in short");
  expect(short.textContent).toMatch(/2 launches/);
  expect(short.textContent).toMatch(/8 experiments/);
  expect(short.textContent).toMatch(/4 configurations/);

  const went = within(screen.getByRole("img", { name: "How the mission went" }));
  expect(went.getByLabelText("Launch #1")).toBeTruthy();
  expect(went.getByLabelText("Launch #2")).toBeTruthy();

  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  for (const name of ["A0", "A1", "B0", "B1"]) expect(ring.getByRole("button", { name: new RegExp(`^${name} `) })).toBeTruthy();
  expect(ring.getByRole("button", { name: /^B1 / }).getAttribute("aria-pressed")).toBe("true");
  // The path to the best is drawn as such.
  expect(ring.getByLabelText("Link B0 – B1").getAttribute("data-path")).toBe("true");

  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(selected.getByText("B1 · selected")).toBeTruthy();
  expect(selected.getByLabelText("Its score").textContent).toBe("0.750");
  expect(selected.getByText("Differs from attn.yaml")).toBeTruthy();
  const changed = selected.getByLabelText("Its settings changed").textContent ?? "";
  expect(changed).toMatch(/lr/);
  expect(changed).toMatch(/1e-3 → 3e-4/);
  expect(selected.getByLabelText("Its runs").textContent).toMatch(/probes\/attn-lr\/000/);
});

test("a dot clicked is the one selected", async () => {
  renderAt(`/missions/${PATH}`);

  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));

  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(selected.getByText("A1 · selected")).toBeTruthy();
  expect(selected.getByLabelText("Its score").textContent).toBe("0.730");
  expect(selected.getByText("Differs from train.yaml")).toBeTruthy();
  expect(ring.getByRole("button", { name: /^A1 / }).getAttribute("aria-pressed")).toBe("true");
});

test("the outcome picked asks the overview again by it", async () => {
  const bridge = renderAt(`/missions/${PATH}`, (url) => {
    const reading = url.searchParams.get("reading") ?? "mean_last_n";
    const base = overviewAnswer();
    return { ...base, outcome: { ...base.outcome!, reading } };
  });

  fireEvent.click(await screen.findByRole("button", { name: "Outcome" }));
  fireEvent.click(await screen.findByRole("radio", { name: "best" }));

  await waitFor(() => expect(overviewAsked(bridge.asked).some((url) => url.searchParams.get("reading") === "best")).toBe(true));
  const asked = overviewAsked(bridge.asked).find((url) => url.searchParams.get("reading") === "best")!;
  expect(asked.searchParams.get("file")).toBe(PATH);
  expect(asked.searchParams.get("metric")).toBe("val/acc:max");
  await waitFor(() => expect(screen.getByRole("button", { name: "Outcome" }).textContent).toMatch(/val\/acc · best · higher is better/));
});

test("a mission whose launches are not here says so, and offers to fetch them", async () => {
  renderAt(`/missions/${PATH}`, () => {
    const base = overviewAnswer();
    return { ...base, launches: [base.launches[0]!, { ...base.launches[1]!, here: false }] };
  });

  expect(await screen.findByRole("button", { name: /Fetch/ })).toBeTruthy();
  expect(within(screen.getByRole("img", { name: "How the mission went" })).getByLabelText("Launch #2").textContent).toMatch(/not fetched/);
});

test("the mission file and its launches are tabs of their own", async () => {
  const bridge = renderAt(`/missions/${PATH}`);

  fireEvent.click(await screen.findByRole("tab", { name: "Mission file" }));
  expect(await screen.findByRole("region", { name: "Mission summary" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "New launch" })).toBeTruthy();
  await waitFor(() => expect(bridge.router.state.location.search).toMatchObject({ tab: "file" }));

  fireEvent.click(screen.getByRole("tab", { name: "Launches" }));
  expect(await screen.findByRole("region", { name: "Launches" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Mission summary" })).toBeNull();
});

test("the configurations as a tree: a leaf per configuration, a click selects it, a recipe added splits by it", async () => {
  renderAt(`/missions/${PATH}`);

  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  for (const name of ["A0", "A1", "B0", "B1"]) expect(tree.getByRole("button", { name: new RegExp(`^${name} `) })).toBeTruthy();
  expect(tree.getByRole("button", { name: /^B1 / }).getAttribute("aria-pressed")).toBe("true");
  expect(tree.getByRole("button", { name: /^Level session file/ })).toBeTruthy();

  fireEvent.click(tree.getByRole("button", { name: /^A0 / }));
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText("A0 · selected")).toBeTruthy();

  const recipe = tree.getByRole("button", { name: "Split by recipe too" });
  fireEvent.pointerDown(recipe, { button: 0, clientX: 10 });
  fireEvent.pointerUp(recipe, { button: 0, clientX: 10 });
  expect(await tree.findByRole("button", { name: /^Level recipe/ })).toBeTruthy();
  expect(tree.queryByRole("button", { name: "Split by recipe too" })).toBeNull();
  fireEvent.click(tree.getByRole("button", { name: "Split no more by recipe" }));
  expect(await tree.findByRole("button", { name: "Split by recipe too" })).toBeTruthy();
});

test("the bottom: what each setting does, or every experiment, a part of an axis kept by dragging along it", async () => {
  renderAt(`/missions/${PATH}`);

  const lr = within(await screen.findByRole("group", { name: "What lr does" }));
  expect(lr.getByLabelText("lr in its pairs").textContent).toBe("3e-4 better in 2 of 2 pairs");
  expect(within(screen.getByRole("group", { name: "What session file does" })).getByLabelText("session file in its pairs").textContent)
    .toBe("attn.yaml better in 2 of 2 pairs");
  fireEvent.click(lr.getByRole("button", { name: /^A0 / }));
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText("A0 · selected")).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "Every experiment" }));
  const figure = await screen.findByRole("img", { name: "Every experiment across the settings" });
  const all = within(figure);
  expect(all.getAllByLabelText(/ of [AB]\d$/)).toHaveLength(8);
  // Kept: the top of the outcome's axis (the plot spans 34 to 232 down the drawing).
  fireEvent.pointerDown(all.getByRole("slider", { name: "Keep a part of val/acc" }), { button: 0, clientY: 34, pointerId: 1 });
  fireEvent.pointerMove(figure, { clientY: 60, pointerId: 1 });
  fireEvent.pointerUp(figure, { clientY: 60, pointerId: 1 });
  await waitFor(() => expect(all.getAllByLabelText(/ of [AB]\d kept$/)).toHaveLength(2));
  expect(all.getAllByLabelText(/ of [AB]\d kept$/).every((line) => /of B1 kept$/.test(line.getAttribute("aria-label")!))).toBe(true);
  expect(all.getAllByLabelText(/ left out$/)).toHaveLength(6);
  expect(all.getByLabelText("val/acc kept")).toBeTruthy();
});
