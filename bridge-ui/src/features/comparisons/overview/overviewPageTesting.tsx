/** The mission page with its overview, rendered as the app routes it, over a fake bridge answering what it asks:
 * for tests of the overview and of the links to it. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";

import { bridgeClient } from "../../../api/client";
import { BridgeProvider } from "../../../api/hooks";
import type { Model } from "../../../api/models";
import { fakeBridge, json, liveEventStream } from "../../../api/testing";
import { routeTree } from "../../../app/router";
import { rememberedBefore } from "../../../ui/kept";
import { FIRST, overviewAnswer, SECOND, VERDICT } from "./overviewTesting";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
export const MISSION_PATH = "campaigns/vit/missions/sweep.yaml";
const MISSION = { name: "sweep", base: { config_file: "configs/train.yaml" }, jobs: { train: { recipes: [{ name: "lr" }] } } };
const FILE: Model<"MissionFileView"> = { path: MISSION_PATH, sha256: "s", text: "name: sweep\n", mission: MISSION, version: "v2", generated_from: null,
  recipe_experiments: { train: [{ combinations: 1, combinations_run: 1, experiments: 1 }] } };

/** A launch of the mission file, as `/missions` lists it. */
export function launchOf(id: string, created: string): Model<"Mission"> {
  return {
    mission: id, created, host: { transport: "ssh", name: "cluster" }, launched_with_host: "cluster",
    batch_dir: `/scratch/${id}`, description: null, experiment_count: 4, status: "submitted", error: null,
    origin: "local", submitted_from: null, state: null, active: null, experiment_states: null, now: null,
    problem: null, observed_at: null, state_is_final: false, launch_notice: null, attempts: [], campaign: "vit", launched_file: MISSION_PATH,
    file_now: MISSION_PATH, mission_file_version: "v2", number: null, version_number: null, one_session_file: null, kind: null, session_values: null, source_missions: [], trained_from: [],
  };
}

/** The app at `path`, the overview answered by `overview` (given the address asked); `answer`: anything else asked. */
export function renderOverviewAt(path: string, overview: (url: URL) => Model<"MissionOverviewView"> = () => overviewAnswer(),
  answer: (url: URL) => Response | undefined = () => undefined) {
  const bridge = fakeBridge((url) => {
    const own = answer(url);
    if (own) return own;
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === `/api/v1/mission-files/${MISSION_PATH}`) return json(FILE);
    if (url.pathname === "/api/v1/launch-states/events") return liveEventStream().response;
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/missions/overview") return json(overview(url));
    if (url.pathname === "/api/v1/missions/overview/verdict") return json(VERDICT);
    if (url.pathname === "/api/v1/missions") {
      return json({ items: [launchOf(SECOND, "2026-12-05T09:00:00Z"), launchOf(FIRST, "2026-12-01T09:00:00Z")], next_cursor: null, unreachable_hosts: [] });
    }
    return undefined;
  });
  // By a reader who chose the Graph view of this mission before (it opens as the tree): what these tests are of.
  rememberedBefore(`missionOverview:view:${path.match(/^\/missions\/([^?#]+)/)?.[1] ?? ""}`, "graph");
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { ...bridge, router };
}
