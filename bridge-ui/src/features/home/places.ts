/** Where a file or a launch belongs, read from the file-and-launch graph
 * (the one Home draws): a launch under the launch whose checkpoints it
 * analyses, else under the mission it was launched from; a file in its
 * campaign. */

import type { Graph, GraphNode } from "../../ui/graphs";
import { fileNodeId, launchNodeId, type NodePage, pageOf } from "./pages";

/** What is known of where things belong. `undefined`: not read yet; null: nowhere, or not known of. */
export interface Places {
  /** The page a launch belongs under. */
  ofLaunch: (launch: string) => NodePage | null | undefined;
  /** The campaign a file is in. */
  campaignOf: (path: string) => string | null | undefined;
  /** Whether a launch analyses another's checkpoints. */
  analyses: (launch: string) => boolean | undefined;
  /** The name a file gives itself (a mission's `name`); null: it gives none. */
  nameOf: (path: string) => string | null | undefined;
}

/** Before the graph is read. */
export const NOT_READ: Places = { ofLaunch: () => undefined, campaignOf: () => undefined, analyses: () => undefined, nameOf: () => undefined };
/** When it cannot be. */
export const UNKNOWN: Places = { ofLaunch: () => null, campaignOf: () => null, analyses: () => false, nameOf: () => null };

/** Whether `ask` waits for the graph: it asks something of places that only the graph knows. */
export function waitsForGraph(ask: (places: Places) => unknown): boolean {
  let asked = false;
  const watched = Object.fromEntries(Object.entries(NOT_READ).map(([key, answer]) =>
    [key, (value: string) => { asked = true; return (answer as (value: string) => unknown)(value); }])) as unknown as Places;
  ask(watched);
  return asked;
}

export function placesIn(graph: Graph): Places {
  const byId = new Map<string, GraphNode>(graph.nodes.map((node) => [node.id, node]));
  const from = (id: string, relation: string) => graph.edges.filter((edge) => edge.source === id && edge.relation === relation)
    .flatMap((edge) => byId.get(edge.target) ?? []);
  return {
    ofLaunch: (launch) => {
      const id = launchNodeId(launch);
      // An analysis of one launch is under it; of several, or of none here, under its mission.
      const analysed = from(id, "analyses");
      const page = analysed.length === 1 ? pageOf(analysed[0]!) : null;
      return page ?? from(id, "launched_from").map(pageOf)[0] ?? null;
    },
    campaignOf: (path) => {
      const data = byId.get(fileNodeId(path))?.data;
      return data?.type === "file" ? data.campaign : null;
    },
    // A launch made since the graph was read is not in it: not known yet.
    analyses: (launch) => (byId.has(launchNodeId(launch)) ? from(launchNodeId(launch), "analyses").length > 0 : undefined),
    nameOf: (path) => {
      const data = byId.get(fileNodeId(path))?.data;
      return data?.type === "file" ? data.declared_name : null;
    },
  };
}
