/** How Home draws the file-and-launch graph: each kind of config file and
 * launch a shape (launches and the files every mission uses hidden at
 * first), each relation in words, dots coloured by campaign, kind or the
 * state of the newest launch, and what a dot says on hover. */

import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import type { Graph, GraphNode, GraphStyle, KindStyle } from "../../ui/graphs";

type FileData = Model<"FileNodeData">;
type LaunchData = Model<"LaunchNodeData">;

export const KINDS: Record<string, KindStyle> = {
  mission: { name: ["mission", "Missions"], shape: "diamond", size: 13, shown: true },
  session: { name: ["session", "Sessions"], shape: "circle", size: 10, shown: true },
  fragment: { name: ["shared component", "Shared components"], shape: "square", size: 9, shown: true },
  other: { name: ["other file", "Other files"], shape: "triangle", size: 9, shown: true },
  missing: { name: ["missing file", "Missing files"], shape: "circle", size: 10, shown: true, hollow: true },
  // Every mission uses the project file: shown, it would pull everything into one star.
  project: { name: ["project file", "Project file"], shape: "square", size: 9, shown: false },
  requirements: { name: ["requirements file", "Requirements files"], shape: "square", size: 9, shown: false },
  // A campaign's own file (its description): nothing names it.
  campaign: { name: ["campaign file", "Campaign files"], shape: "square", size: 9, shown: false },
  launch: { name: ["launch", "Launches"], shape: "circle", size: 6, shown: false },
  missing_launch: { name: ["launch not on this machine", "Launches not on this machine"], shape: "circle", size: 6, shown: false,
    hollow: true },
};

export const RELATIONS: GraphStyle["relations"] = {
  includes: { says: "includes" },
  runs: { says: "runs" },
  uses_project: { says: "uses as its project file" },
  installs: { says: "installs" },
  launched_from: { says: "launched from", dashed: true },
  runs_after: { says: "runs after" },
  analyses: { says: "analyses the checkpoints of", dashed: true },
};

export const NO_CAMPAIGN = "In no campaign";
export const SHARED = "Shared components";
export const NOT_HERE = "Not on this machine";
export const NOT_LAUNCHED = "Not launched";

function fileData(node: GraphNode): FileData | null {
  return node.data?.type === "file" ? node.data : null;
}

export function launchData(node: GraphNode): LaunchData | null {
  return node.data?.type === "launch" ? node.data : null;
}

/** A launch's state in a word: how it stands as last observed, else its status. */
export function launchState(launch: LaunchData): string {
  return launch.state ?? launch.status;
}

/** The campaign a node is in, as the legend names it. */
export function campaignOf(node: GraphNode): string {
  const file = fileData(node);
  if (file) return file.shared ? SHARED : file.campaign ?? NO_CAMPAIGN;
  const launch = launchData(node);
  return launch ? launch.campaign ?? NO_CAMPAIGN : NOT_HERE;
}

/** The state of the newest launch made from each file, by its node id. */
export function newestLaunchStates(graph: Graph): Map<string, string> {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const newest = new Map<string, LaunchData>();
  for (const edge of graph.edges) {
    const launch = edge.relation === "launched_from" ? launchData(byId.get(edge.source)!) : null;
    const known = newest.get(edge.target);
    if (launch && (!known || (launch.created ?? "") > (known.created ?? ""))) newest.set(edge.target, launch);
  }
  return new Map([...newest].map(([file, launch]) => [file, launchState(launch)]));
}

/** What a dot says on hover: what it is, where, and how it stands. */
export function says(node: GraphNode): string[] {
  const kind = KINDS[node.kind]?.name[0] ?? node.kind;
  const file = fileData(node);
  if (file) {
    const where = file.shared ? "shared by every campaign" : file.campaign ? `campaign ${file.campaign}` : "in no campaign";
    return [node.label, `${kind} · ${where}`, ...(file.problem ? [file.problem] : [])];
  }
  const launch = launchData(node);
  if (launch) {
    return [node.label, `${launchState(launch)}${launch.launched_with_host ? ` on ${launch.launched_with_host}` : ""}`,
      ...(launch.created ? [`launched ${ago(launch.created)}`] : [])];
  }
  return [node.label, kind];
}

/** Home's style for `graph`: colouring by the newest launch's state reads the graph's launches. */
export function homeGraphStyle(graph: Graph): GraphStyle {
  const states = newestLaunchStates(graph);
  return {
    kinds: KINDS,
    relations: RELATIONS,
    colourings: {
      campaign: campaignOf,
      kind: (node) => KINDS[node.kind]?.name[1] ?? node.kind,
      "newest launch": (node) => {
        const launch = launchData(node);
        return launch ? launchState(launch) : states.get(node.id) ?? NOT_LAUNCHED;
      },
    },
    says,
    wrong: (node) => Boolean(fileData(node)?.problem ?? launchData(node)?.error),
  };
}

/** Home's style around one file or launch (a local graph): its launches shown from the start. */
export function localGraphStyle(graph: Graph): GraphStyle {
  const style = homeGraphStyle(graph);
  return {
    ...style,
    kinds: { ...style.kinds, launch: { ...KINDS.launch!, shown: true }, missing_launch: { ...KINDS.missing_launch!, shown: true } },
  };
}
