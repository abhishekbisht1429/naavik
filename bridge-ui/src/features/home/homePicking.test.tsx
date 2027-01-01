/** Picking Home's dots for comparison: Compare turns picking on, a launch, an experiment or a config file clicked is
 * picked into the tray (the one a mission's page shows too), two or more open the Comparisons page as sides. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, liveEventStream } from "../../api/testing";
import { routeTree } from "../../app/router";
import { fakeGraphRenderer, type Graph, type GraphNode, GraphRenderersContext } from "../../ui/graphs";
import { launchOf, MISSION_PATH } from "../comparisons/overview/overviewPageTesting";
import { FIRST, overviewAnswer, SECOND } from "../comparisons/overview/overviewTesting";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const SMALL = "campaigns/vit/sessions/small.yaml";
const PROJECT = "project.yaml";

const file = (path: string, kind: string): GraphNode => ({ id: `file:${path}`, kind, label: path, data: { type: "file", path, kind, problem: null,
  session_type: null, modified: null, runs_session_types: null, declared_name: null, campaign: "vit", shared: false, subfolder: "" } });
const GRAPH: Graph = {
  kinds: ["mission", "session", "project", "launch", "experiment"], relations: ["runs", "launched_from", "experiment_of", "uses_project"], problems: [],
  nodes: [file(MISSION_PATH, "mission"), file(SMALL, "session"), file(PROJECT, "project"),
    { id: `launch:${FIRST}`, kind: "launch", label: FIRST, data: { type: "launch", mission: FIRST, campaign: "vit", state: "done",
      status: "submitted", source_missions: [] } as unknown as GraphNode["data"] },
    { id: `experiment:${FIRST}/probes/lr/000`, kind: "experiment", label: "probes/lr/000",
      data: { type: "experiment", launch: FIRST, campaign: "vit", name: "probes/lr/000", values: "", state: "done" } }],
  edges: [
    { source: `file:${MISSION_PATH}`, target: `file:${SMALL}`, relation: "runs" },
    { source: `launch:${FIRST}`, target: `file:${MISSION_PATH}`, relation: "launched_from" },
    { source: `experiment:${FIRST}/probes/lr/000`, target: `launch:${FIRST}`, relation: "experiment_of" },
  ],
};
const LAUNCH_SIDE = { name: FIRST, targets: [`launch:${FIRST}`] };
const FILE_SIDE = { name: "small.yaml", targets: [`file:${SMALL}`] };

/** The control room at `path`, over a bridge that answers Home's graph and the mission's page. */
function renderAt(path: string) {
  const graphs = fakeGraphRenderer();
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/launch-states/events") return liveEventStream().response;
    return ({
      "/api/v1/meta": json({ naavik_version: "0.9", api_version: 1, repository: "/r" }),
      "/api/v1/campaigns": json([]),
      "/api/v1/graphs/file-and-launch": json(GRAPH),
      [`/api/v1/mission-files/${MISSION_PATH}`]: json({ path: MISSION_PATH, sha256: "s", text: "name: sweep\n", version: "v2", generated_from: null,
        mission: { name: "sweep", base: { config_file: "configs/train.yaml" }, jobs: { train: { recipes: [{ name: "lr" }] } } },
        recipe_experiments: { train: [{ combinations: 1, combinations_run: 1, experiments: 1 }] } }),
      "/api/v1/hosts": json({ warnings: [], items: [] }),
      "/api/v1/missions/overview": json(overviewAnswer()),
      "/api/v1/missions": json({ items: [launchOf(SECOND, "2026-12-05T09:00:00Z"), launchOf(FIRST, "2026-12-01T09:00:00Z")], next_cursor: null, unreachable_hosts: [] }),
    })[url.pathname] ?? json({ items: [], files: [], references: [], problems: [], sessions: [], missions: [], shared_components: [], other_files: [],
      in_no_campaign: [], warnings: [], next_cursor: null });
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <GraphRenderersContext.Provider value={graphs.load}><RouterProvider router={router} /></GraphRenderersContext.Provider>
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, graphs };
}

/** Home, its graph drawn: the drawing to click dots of. */
async function openHome() {
  const rendered = renderAt("/");
  await waitFor(() => expect(rendered.graphs.drawings.length).toBeGreaterThan(0));
  const click = (id: string) => act(() => rendered.graphs.drawings[0]!.select(id));
  const dot = (id: string) => rendered.graphs.drawings[0]!.scenes.at(-1)!.dots.find((each) => each.id === id);
  return { ...rendered, click, dot };
}

const trayIn = (among: Pick<typeof screen, "getByRole">) => within(among.getByRole("region", { name: "Picked to compare" }));
const picked = (tray = trayIn(screen)) => tray.queryAllByRole("listitem").map((item) => item.getAttribute("aria-label"));
const sidesOf = (link: HTMLElement) => JSON.parse(new URL(link.getAttribute("href")!, "http://control.room").searchParams.get("sides")!);

test("Compare turns picking on: a launch and a file clicked are picked into one tray and marked, in place of being selected", async () => {
  const { click, dot, router } = await openHome();
  expect(screen.queryByRole("region", { name: "Picked to compare" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expect(screen.getByRole("button", { name: "Compare" }).getAttribute("aria-pressed")).toBe("true");
  expect(trayIn(screen).getByText(/click a launch, an experiment or a config file to pick it/)).toBeTruthy();

  click(`launch:${FIRST}`);
  click(`file:${SMALL}`);
  expect(picked()).toEqual([`Picked ${FIRST}`, "Picked small.yaml"]);
  expect(within(trayIn(screen).getByRole("listitem", { name: `Picked ${FIRST}` })).getByText("baseline")).toBeTruthy();
  // Picked, not selected: no side panel, and its dot wears the pick's ring.
  expect(screen.queryByLabelText("Selected")).toBeNull();
  await waitFor(() => expect(dot(`file:${SMALL}`)!.picked).toBe(true));
  expect(dot(`file:${MISSION_PATH}`)!.picked).toBeUndefined();

  // Clicked again: taken out; and picked again.
  click(`file:${SMALL}`);
  expect(picked()).toEqual([`Picked ${FIRST}`]);
  await waitFor(() => expect(dot(`file:${SMALL}`)!.picked).toBeUndefined());
  click(`file:${SMALL}`);

  const compare = trayIn(screen).getByRole("link", { name: "Compare 2" });
  expect(sidesOf(compare)).toEqual([LAUNCH_SIDE, FILE_SIDE]);
  fireEvent.click(compare);
  await waitFor(() => expect(router.state.location.pathname).toBe("/comparisons"));
  expect(router.state.location.search).toMatchObject({ sides: [LAUNCH_SIDE, FILE_SIDE], baseline: FIRST, lens: "overview" });
});

test("what is not compared is not picked, and the tray says so; an experiment is picked by its name", async () => {
  const { click } = await openHome();
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));

  click(`file:${PROJECT}`);
  expect(picked()).toEqual([]);
  expect(trayIn(screen).getByRole("status").textContent).toMatch(/^project\.yaml \(project file\) is not compared/);

  click(`experiment:${FIRST}/probes/lr/000`);
  expect(picked()).toEqual(["Picked lr/000"]);
  expect(trayIn(screen).queryByRole("status")).toBeNull();
  expect(trayIn(screen).getByRole("button", { name: "Compare 1" }).hasAttribute("disabled")).toBe(true);
});

test("leaving picking, a click selects again; the side panel adds its dot to the comparison and takes it out", async () => {
  const { click } = await openHome();
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  click(`launch:${FIRST}`);
  fireEvent.click(trayIn(screen).getByRole("button", { name: "Done" }));
  expect(screen.getByRole("button", { name: "Compare" }).getAttribute("aria-pressed")).toBe("false");
  expect(picked()).toEqual([`Picked ${FIRST}`]);

  click(`file:${SMALL}`);
  const panel = within(await screen.findByLabelText("Selected"));
  expect(picked()).toEqual([`Picked ${FIRST}`]);
  fireEvent.click(panel.getByRole("button", { name: "Add to comparison" }));
  expect(picked()).toEqual([`Picked ${FIRST}`, "Picked small.yaml"]);
  fireEvent.click(panel.getByRole("button", { name: "Remove from comparison" }));
  expect(picked()).toEqual([`Picked ${FIRST}`]);
  expect(panel.getByRole("button", { name: "Add to comparison" })).toBeTruthy();

  // What is not compared has no such action.
  click(`file:${PROJECT}`);
  await waitFor(() => expect(within(screen.getByLabelText("Selected")).getByText("project file")).toBeTruthy());
  expect(within(screen.getByLabelText("Selected")).queryByRole("button", { name: /comparison/ })).toBeNull();
});

test("the list picks as the drawing does: a row clicked while picking is picked, and says so", async () => {
  await openHome();
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  fireEvent.click(screen.getByRole("radio", { name: "List" }));
  const list = within(await screen.findByRole("table", { name: "Shown" }));
  fireEvent.click(list.getByText(SMALL));
  expect(picked()).toEqual(["Picked small.yaml"]);
  expect(within(list.getByText(SMALL).closest("tr")!).getByLabelText("Picked")).toBeTruthy();
  expect(within(list.getByText(MISSION_PATH).closest("tr")!).queryByLabelText("Picked")).toBeNull();
});

test("what is picked on Home is in the tray of a mission's page, where its configurations are picked with it", async () => {
  const { click, router } = await openHome();
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  click(`launch:${FIRST}`);
  click(`file:${SMALL}`);

  await act(() => router.navigate({ to: "/missions/$", params: { _splat: MISSION_PATH } }));
  const configurations = within(await screen.findByRole("region", { name: "Configurations" }));
  // The same tray, there without the page picking.
  expect(picked(trayIn(configurations))).toEqual([`Picked ${FIRST}`, "Picked small.yaml"]);
  expect(trayIn(configurations).queryByRole("button", { name: "Done" })).toBeNull();

  fireEvent.click(configurations.getByRole("button", { name: "Compare" }));
  fireEvent.click(within(configurations.getByRole("img", { name: "Configurations as a tree" })).getByRole("button", { name: /^B1 / }));
  expect(picked(trayIn(configurations))).toEqual([`Picked ${FIRST}`, "Picked small.yaml", "Picked B1"]);
  expect(sidesOf(trayIn(configurations).getByRole("link", { name: "Compare 3" }))).toEqual([
    LAUNCH_SIDE, FILE_SIDE, { name: "B1", targets: [`experiment:${SECOND}/probes/attn-lr/000`, `experiment:${SECOND}/probes/attn-lr/001`] },
  ]);
});
