/** How Home draws the file-and-launch graph: each kind of config file and
 * launch (launches and the files every mission uses hidden at first) and
 * its tier (launches at the top, then missions, sessions, shared
 * components), each relation in words, dots coloured by kind, campaign or
 * the state of the newest launch, rings by campaign or by folder, and what
 * a dot says on hover. */

import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import type { Graph, GraphNode, GraphStyle, GroupStep, KindStyle } from "../../ui/graphs";

type FileData = Model<"FileNodeData">;
type LaunchData = Model<"LaunchNodeData">;

/** In the order kinds take colours (Colour by kind), so a kind has its colour in every repository. */
export const KINDS: Record<string, KindStyle> = {
  mission: { name: ["mission", "Missions"], shown: true, tier: 1 },
  session: { name: ["session", "Sessions"], shown: true, tier: 2 },
  fragment: { name: ["shared component", "Shared components"], shown: true, tier: 3 },
  other: { name: ["other file", "Other files"], shown: true, tier: 4 },
  launch: { name: ["launch", "Launches"], shown: false, tier: 0 },
  missing: { name: ["missing file", "Missing files"], shown: true, hollow: true, tier: 4 },
  missing_launch: { name: ["launch not on this machine", "Launches not on this machine"], shown: false, hollow: true, tier: 0 },
  // Every mission uses the project file: shown, it would pull everything into one star.
  project: { name: ["project file", "Project file"], shown: false, tier: 5 },
  requirements: { name: ["requirements file", "Requirements files"], shown: false, tier: 5 },
  // A campaign's own file (its description): nothing names it.
  campaign: { name: ["campaign file", "Campaign files"], shown: false, tier: 5 },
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

/** The campaign a node is in, as a ring's group; none for a shared component (it is every campaign's) or a node in
 * no campaign. */
function campaignStep(node: GraphNode): GroupStep[] {
  const campaign = fileData(node)?.shared ? null : fileData(node)?.campaign ?? launchData(node)?.campaign ?? null;
  return campaign === null ? [] : [{ key: `campaign:${campaign}`, name: campaign }];
}

/** A node's rings by folder: its campaign's, then one per folder of its subfolder (in a campaign or out of
 * them, so mirrored folders of sessions and shared components are one ring). A launch: its campaign's only. */
function folderSteps(node: GraphNode): GroupStep[] {
  const campaign = campaignStep(node);
  const folders = (fileData(node)?.subfolder ?? "").split("/").filter((folder) => folder !== "");
  const under = campaign[0]?.key ?? "outside";
  return [...campaign, ...folders.map((folder, at) => ({ key: `${under}/${folders.slice(0, at + 1).join("/")}`, name: folder }))];
}

/** What is written beside a dot: a file's name (its path's last part), a launch's ID. */
export function nameOf(node: GraphNode): string {
  return fileData(node) ? node.label.slice(node.label.lastIndexOf("/") + 1) : node.label;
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
      kind: (node) => KINDS[node.kind]?.name[1] ?? node.kind,
      campaign: campaignOf,
      "newest launch": (node) => {
        const launch = launchData(node);
        return launch ? launchState(launch) : states.get(node.id) ?? NOT_LAUNCHED;
      },
    },
    colourOrders: { kind: Object.values(KINDS).map((kind) => kind.name[1]) },
    groupings: { campaign: campaignStep, folder: folderSteps },
    name: nameOf,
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
