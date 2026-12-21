/** How Home draws the file-and-launch graph: each kind of config file,
 * launch and experiment (launches, experiments and the files every mission
 * uses hidden at first) and its tier (shared components at the top, then
 * sessions, missions, launches, experiments), each relation in words, dots
 * coloured by kind (a session, mission or launch by its type too: training,
 * analysis, mixed) or the state of the newest launch, a launch's or an
 * experiment's own state at its middle, rings round campaigns, folders,
 * missions and launches (each switched on or off), and what a dot says on
 * hover. */

import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import { type StateTone, stateTone } from "../../ui/StateBadge";
import type { Graph, GraphNode, GraphStyle, GroupStep, KindStyle } from "../../ui/graphs";
import { MISSIONS_NOT_KNOWN, missionTypeOf, MIXED_MISSIONS } from "../campaigns/campaigns";
import { experimentName, launchName } from "../launches/launchIds";
import { typeLabel } from "../sessions/sessions";
import { campaignRingId, launchNodeId, launchRingId, missionRingId } from "./pages";

type FileData = Model<"FileNodeData">;
type LaunchData = Model<"LaunchNodeData">;
type ExperimentData = Model<"ExperimentNodeData">;

/** What a file is made from is above it, and what is made from it below. */
export const KINDS: Record<string, KindStyle> = {
  mission: { name: ["mission", "Missions"], shown: true, tier: 3 },
  session: { name: ["session", "Sessions"], shown: true, tier: 2 },
  fragment: { name: ["shared component", "Shared components"], shown: true, tier: 1 },
  other: { name: ["other file", "Other files"], shown: true, tier: 1 },
  launch: { name: ["launch", "Launches"], shown: false, tier: 4 },
  experiment: { name: ["experiment", "Experiments"], shown: false, tier: 5 },
  missing: { name: ["missing file", "Missing files"], shown: true, dashed: true, tier: 1 },
  missing_launch: { name: ["launch not on this machine", "Launches not on this machine"], shown: false, dashed: true, tier: 4 },
  // Every mission uses the project file: shown, it would pull everything into one star.
  project: { name: ["project file", "Project file"], shown: false, tier: 0 },
  requirements: { name: ["requirements file", "Requirements files"], shown: false, tier: 0 },
  // A campaign's own file (its description): nothing names it.
  campaign: { name: ["campaign file", "Campaign files"], shown: false, tier: 0 },
};

/** The colour of each kind (Colour by kind), in the legend's order: a family of hues for missions, one for sessions
 * and one for launches, its types clearly different shades. Any two are told apart (OKLab, ×100: 19 or more to
 * normal sight, 8 or more to colour-blind sight, the rest's grey aside): measure again when changing one. */
const KIND_COLOURS: Record<string, string> = {
  "Training missions": "#00e5ff", "Analysis missions": "#3399ff", "Mixed missions": "#00b386",
  "Training sessions": "#ff2bd6", "Analysis sessions": "#9500ff",
  "Shared components": "#a3ff12",
  Launches: "#ffa100", "Analysis launches": "#c26100", Experiments: "#ffeecc",
};

export const RELATIONS: GraphStyle["relations"] = {
  includes: { says: "includes" },
  runs: { says: "runs" },
  uses_project: { says: "uses as its project file" },
  installs: { says: "installs" },
  launched_from: { says: "launched from", dashed: true },
  runs_after: { says: "runs after" },
  analyses: { says: "analyses the checkpoints of", dashed: true },
  trained_from: { says: "was trained from the checkpoints of", dashed: true },
  experiment_of: { says: "is an experiment of" },
};

export const NOT_LAUNCHED = "Not launched";
export const NOT_OBSERVED = "not observed yet";

function fileData(node: GraphNode): FileData | null {
  return node.data?.type === "file" ? node.data : null;
}

export function launchData(node: GraphNode): LaunchData | null {
  return node.data?.type === "launch" ? node.data : null;
}

export function experimentData(node: GraphNode): ExperimentData | null {
  return node.data?.type === "experiment" ? node.data : null;
}

/** The session type a file or launch is of: a session's own, the one a mission runs (or `MIXED_MISSIONS`), "analysis"
 * for a launch analysing others' checkpoints; null when it has none or that is not known. */
function typeOf(node: GraphNode): string | null {
  const file = fileData(node);
  if (file?.kind === "session") return file.session_type;
  if (file?.kind === "mission") {
    const type = missionTypeOf(file.runs_session_types);
    return type === MISSIONS_NOT_KNOWN ? null : type;
  }
  return (launchData(node)?.source_missions.length ?? 0) > 0 ? "analysis" : null;
}

/** What a node is, one of them: its kind, with its type when it has one ("analysis mission"). */
export function kindName(node: GraphNode): string {
  const name = KINDS[node.kind]?.name[0] ?? node.kind;
  const type = typeOf(node);
  return type === null ? name : `${type === MIXED_MISSIONS ? "mixed" : type.replace(/_/g, " ")} ${name}`;
}

/** The group a node is in when coloured by kind: many of what it is ("Analysis missions"). */
function kindGroup(node: GraphNode): string {
  const many = KINDS[node.kind]?.name[1] ?? node.kind;
  const type = typeOf(node);
  if (type !== null) return `${type === MIXED_MISSIONS ? "Mixed" : typeLabel(type)} ${many.toLowerCase()}`;
  return node.kind === "session" || node.kind === "mission" ? `${many}, type not known` : many;
}

/** A launch's state in a word: how it stands as last observed, else its status. */
export function launchState(launch: LaunchData): string {
  return launch.state ?? launch.status;
}

/** The campaign a node is in, as a ring's group; none for a shared component (it is every campaign's) or a node in
 * no campaign. */
function campaignStep(node: GraphNode): GroupStep[] {
  const campaign = fileData(node)?.shared ? null
    : fileData(node)?.campaign ?? launchData(node)?.campaign ?? experimentData(node)?.campaign ?? null;
  return campaign === null ? [] : [{ key: campaignRingId(campaign), name: campaign }];
}

/** A session's or shared component's folders, as rings: one per folder of its subfolder, under its campaign (or
 * out of them), so mirrored folders of sessions and shared components are one ring. Drawn round two files or more. */
function folderSteps(node: GraphNode): GroupStep[] {
  if (node.kind !== "session" && node.kind !== "fragment") return [];
  const folders = (fileData(node)?.subfolder ?? "").split("/").filter((folder) => folder !== "");
  const under = campaignStep(node)[0]?.key ?? "outside";
  return folders.map((folder, at) => ({ key: `${under}/${folders.slice(0, at + 1).join("/")}`, name: folder, least: 2 }));
}

/** A campaign's session by its type, as a ring in the one just outside it (its folder's when folders are ringed, else
 * its campaign's): its training sessions in one, its analysis sessions in another. Drawn round two sessions or more;
 * a shared component, which every type uses, is in none. */
function sessionTypeStep(node: GraphNode): GroupStep[] {
  const type = fileData(node)?.kind === "session" ? typeOf(node) : null;
  if (type === null || campaignStep(node).length === 0) return [];
  return [{ key: `type:${type}`, name: `${typeLabel(type)} sessions`, least: 2, inEach: true }];
}

/** The kinds of ring Home's dots may be in, outermost first, as the reader switches them on: campaigns, the
 * folders of sessions and shared components, a campaign's sessions by type, missions (a mission file and the launches made from it, which their
 * experiments are in too; never a session or a shared component, which missions share) and launches (a launch and
 * its experiments, drawn when two of them or more are shown). A launch is in its own mission's ring (an analysis
 * in its analysis mission's), under the name it recorded when its file is gone; a launch's ring is named as the
 * trail names it. */
function ringKindsOf(graph: Graph): Record<string, (node: GraphNode) => GroupStep[]> {
  const launches = new Map(graph.nodes.flatMap((node): [string, LaunchData][] => {
    const launch = launchData(node);
    return launch ? [[node.label, launch]] : [];
  }));
  const launchOf = (node: GraphNode): [string, LaunchData] | null => {
    const id = launchData(node) ? node.label : experimentData(node)?.launch;
    const launch = id === undefined ? undefined : launches.get(id);
    return id === undefined || launch === undefined ? null : [id, launch];
  };
  const missionStep = (path: string): GroupStep => ({ key: missionRingId(path), name: path.replace(/^.*\//, "").replace(/\.ya?ml$/, ""), least: 2 });
  return {
    campaign: campaignStep,
    folder: folderSteps,
    sessionType: sessionTypeStep,
    mission: (node) => {
      const file = fileData(node);
      if (file) return file.kind === "mission" ? [missionStep(file.path)] : [];
      const launch = launchOf(node)?.[1];
      const path = launch ? launch.file_now ?? launch.launched_file : null;
      return path ? [missionStep(path)] : [];
    },
    launch: (node) => {
      const found = launchOf(node);
      if (!found) return [];
      const [id, launch] = found;
      return [{ key: launchRingId(id), name: launchName(id, launch.source_missions.length > 0), least: 3 }];
    },
  };
}

/** What the reader calls each kind of ring. */
const RING_NAMES = { campaign: "Campaigns", folder: "Folders", sessionType: "Session types", mission: "Missions", launch: "Launches" };
/** Each kind of ring's colour, the same in every campaign (checked apart on the neon ground, colour-blind too). The
 * session types' pale pearl is the one colour apart from the other four; it reads as grey, as suits a ring that only
 * sorts (its sessions keep their own colours). */
export const RING_KIND_COLOURS = { campaign: "#3d8bff", folder: "#ff6b5b", sessionType: "#e8e8f0", mission: "#2fd6b5", launch: "#e0c020" };

/** The states a launch or an experiment may be in, grouped as the reader looks for them: by their badges' tones. */
const STATES: { name: string; tone: StateTone }[] = [
  { name: "Running", tone: "blue" }, { name: "Waiting", tone: "yellow" }, { name: "Failed", tone: "red" },
  { name: "Partly failed", tone: "red" }, { name: "Done", tone: "green" }, { name: "Stopped", tone: "orange" },
];

/** A launch with some experiments done and the others failed. */
const PARTLY_FAILED = "partly_failed";

/** A launch's or an experiment's state; null for a file, or before it was observed. */
function stateOf(node: GraphNode): string | null {
  const launch = launchData(node);
  return launch ? launchState(launch) : experimentData(node)?.state ?? null;
}

/** The group of `STATES` a node is in; null when its state says none of them (not known, say). */
function stateGroup(node: GraphNode): string | null {
  const state = stateOf(node);
  if (state === null) return null;
  // Grey badges, as a state that is not known has.
  if (/^not[ _]submitted/.test(state)) return "Waiting";
  if (state === "cancelled") return "Stopped";
  if (state === PARTLY_FAILED) return "Partly failed";
  return STATES.find((group) => group.tone === stateTone(state))?.name ?? null;
}

/** What a file is called: the name it gives itself (a mission's `name`), else its file's name (its path's last part);
 * null for what is no file. */
export function fileNameOf(node: GraphNode): string | null {
  const file = fileData(node);
  return file ? file.declared_name ?? node.label.slice(node.label.lastIndexOf("/") + 1) : null;
}

/** What is written beside a dot: a file's name (`fileNameOf`), a launch's ID, an experiment's short name. */
export function nameOf(node: GraphNode): string {
  if (experimentData(node)) return experimentName(node.label);
  return fileNameOf(node) ?? node.label;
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
  const kind = kindName(node);
  const file = fileData(node);
  if (file) {
    const where = file.shared ? "shared by every campaign" : file.campaign ? `campaign ${file.campaign}` : "in no campaign";
    return [node.label, ...(file.declared_name ? [`named ${file.declared_name}`] : []), `${kind} · ${where}`,
      ...(file.problem ? [file.problem] : [])];
  }
  const launch = launchData(node);
  if (launch) {
    return [node.label, `${launchState(launch)}${launch.launched_with_host ? ` on ${launch.launched_with_host}` : ""}`,
      ...(typeOf(node) === null ? [] : [kind]), ...(launch.created ? [`launched ${ago(launch.created)}`] : [])];
  }
  const experiment = experimentData(node);
  if (experiment) {
    return [node.label, `${kind} of ${experiment.launch}`, experiment.state ?? NOT_OBSERVED, ...(experiment.values ? [experiment.values] : [])];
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
      kind: kindGroup,
      "newest launch": (node) => {
        const launch = launchData(node);
        const experiment = experimentData(node);
        return launch ? launchState(launch) : experiment ? experiment.state ?? NOT_OBSERVED : states.get(node.id) ?? NOT_LAUNCHED;
      },
    },
    colourOrders: { kind: Object.keys(KIND_COLOURS) },
    colours: { kind: KIND_COLOURS },
    groupings: ringKindsOf(graph),
    ringNames: RING_NAMES,
    ringColours: RING_KIND_COLOURS,
    name: nameOf,
    what: kindName,
    centreDot: (node) => {
      const state = stateOf(node);
      // Some experiments done, the others failed: half each.
      return state === null ? null : state === PARTLY_FAILED ? ["green", "red"] as const : stateTone(state);
    },
    states: { groups: STATES, of: stateGroup, under: (node) => { const experiment = experimentData(node); return experiment ? launchNodeId(experiment.launch) : null; } },
    says,
    wrong: (node) => Boolean(fileData(node)?.problem ?? launchData(node)?.error),
  };
}

/** Home's style as the map has it: launches and their experiments shown from the start, in their tiers, a launch named
 * by when it was made. */
export function mapStyle(graph: Graph): GraphStyle {
  const style = localGraphStyle(graph);
  return {
    ...style,
    kinds: { ...style.kinds, experiment: { ...KINDS.experiment!, shown: true } },
    name: (node) => (launchData(node) ? launchName(node.label, typeOf(node) === "analysis") : nameOf(node)),
    tiersAtFirst: true,
    // Every kind of ring at first (the map is for seeing where a page is among the rest) but session types: their
    // sessions' colours tell them apart already, and a type's ring makes its sessions one block on their tier's circle.
    ringsAtFirst: Object.keys(style.groupings ?? {}).filter((kind) => kind !== "sessionType"),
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
