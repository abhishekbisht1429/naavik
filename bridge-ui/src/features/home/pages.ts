/** The page a node of the file-and-launch graph opens: a mission's, a
 * session's canvas, a shared component's canvas, another config file's
 * editor, a launch's, an experiment's; none for something not there (a
 * missing file, a launch whose receipt is not on this machine). */

import type { GraphNode } from "../../ui/graphs";

export type NodePage =
  | { to: "/missions/$" | "/sessions/$" | "/component-files/$" | "/configs/$"; params: { _splat: string } }
  | { to: "/launches/$launch"; params: { launch: string } }
  | { to: "/launches/$launch/experiments/$"; params: { launch: string; _splat: string } };

const FILE_PAGES: Record<string, "/missions/$" | "/sessions/$" | "/component-files/$" | "/configs/$"> = {
  mission: "/missions/$", session: "/sessions/$", fragment: "/component-files/$", other: "/configs/$", project: "/configs/$",
  requirements: "/configs/$",
};

/** The id the file at `path` has in the file-and-launch graph (as `/graphs/file-and-launch` gives it). */
export function fileNodeId(path: string): string {
  return `file:${path}`;
}

/** The id the launch `launch` has in the file-and-launch graph. */
export function launchNodeId(launch: string): string {
  return `launch:${launch}`;
}

/** The id `launch`'s experiment `experiment` has in the file-and-launch graph. */
export function experimentNodeId(launch: string, experiment: string): string {
  return `experiment:${launch}/${experiment}`;
}

/** The id the campaign `campaign`'s ring has in that graph's drawings (a campaign is no dot: its ring is round its files). */
export function campaignRingId(campaign: string): string {
  return `campaign:${campaign}`;
}

/** The ring of the mission file at `path` and its launches. */
export function missionRingId(path: string): string {
  return `mission-ring:${path}`;
}

/** The ring of a launch and its experiments. */
export function launchRingId(launch: string): string {
  return `launch-ring:${launch}`;
}

export function pageOf(node: GraphNode): NodePage | null {
  if (node.data?.type === "file") {
    const to = FILE_PAGES[node.kind];
    return to ? { to, params: { _splat: node.data.path } } : null;
  }
  if (node.data?.type === "launch") return { to: "/launches/$launch", params: { launch: node.data.mission } };
  if (node.data?.type === "experiment") {
    return { to: "/launches/$launch/experiments/$", params: { launch: node.data.launch, _splat: node.data.name } };
  }
  return null;
}
