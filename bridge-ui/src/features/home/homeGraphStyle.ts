/** How Home draws the file-and-launch graph: each kind of config file,
 * launch and experiment (launches, experiments and the files every mission
 * uses hidden at first) and its tier (shared components at the top, then
 * sessions, missions, launches, experiments), each relation in words, dots
 * coloured by kind (a session, mission or launch by its type too: training,
 * analysis, mixed), a launch's or an experiment's own state at its middle, rings round campaigns, folders,
 * missions and launches (each switched on or off), and what a dot says on
 * hover. */

import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import { type StateTone, stateTone } from "../../ui/StateBadge";
import type { Graph, GraphNode, GraphStyle, GroupStep, KindStyle } from "../../ui/graphs";
import { MISSIONS_NOT_KNOWN, missionTypeOf, MIXED_MISSIONS } from "../campaigns/campaigns";
import { experimentName, launchName, missionNameOf } from "../launches/launchIds";
import { missionName } from "../missions/missionName";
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

/** The colour of each kind (Colour by kind), in the legend's order: a family of hues for missions (training teal,
 * analysis blue, mixed a deep sea-green), one for sessions and one for launches, its types clearly different shades.
 * Any two are told apart (OKLab, ×100: 19 or more to normal sight, 8 or more to colour-blind sight, the rest's grey
 * aside; the dataviz validator, all pairs, on the neon ground): measure again when changing one. A mission's or a
 * launch's ring is in its dot's colour. An experiment takes its state's colour (`ownTones`; this one only before it
 * was observed), so the launches, whose rings hold experiments, are a slate violet and a plum: the only shades 15 or
 * more apart, to normal sight, from every state's colour and every other kind's (6 or more colour-blind), and from
 * each other. */
const KIND_COLOURS: Record<string, string> = {
  "Training missions": "#2fd6b5", "Analysis missions": "#3399ff", "Mixed missions": "#1c8f6e",
  "Training sessions": "#ff2bd6", "Analysis sessions": "#9500ff",
  "Shared components": "#a3ff12",
  Launches: "#7569ab", "Analysis launches": "#8a2288", Experiments: "#ffeecc",
};

export const RELATIONS: GraphStyle["relations"] = {
  includes: { says: "includes" },
  runs: { says: "runs" },
  uses_project: { says: "uses as its project file" },
  installs: { says: "installs" },
  // Three relations between launches and what they came from, each its own pattern and its own colour: launches'
  // violet dashes, analyses' blue dots, training's teal dashes and dots.
  launched_from: { says: "launched from", pattern: "dashed", colour: KIND_COLOURS.Launches! },
  runs_after: { says: "runs after" },
  analyses: { says: "analyses the checkpoints of", pattern: "dotted", colour: KIND_COLOURS["Analysis missions"]! },
  trained_from: { says: "was trained from the checkpoints of", pattern: "dashDotted", colour: KIND_COLOURS["Training missions"]! },
  experiment_of: { says: "is an experiment of" },
};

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

/** The kinds of ring Home's dots may be in, outermost first, as the reader switches them on: campaigns, the
 * folders of sessions and shared components, missions (a mission file and the launches made from it, which their
 * experiments are in too; never a session or a shared component, which missions share) and launches (a launch and
 * its experiments, drawn when two of them or more are shown). A launch is in its own mission's ring (an analysis
 * in its analysis mission's), under the name it recorded when its file is gone, and that ring is drawn round a
 * single launch too, never as one with the launch's; a mission's ring is named as the
 * mission is (`missionName`), a launch's as the trail names it. */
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
  // A mission's ring is called as the mission is (`missionName`): its file's `name`, else (its file gone) the name
  // its newest launch recorded, else its file's name.
  const declared = new Map(graph.nodes.flatMap((node): [string, string | null][] => {
    const file = fileData(node);
    return file?.kind === "mission" ? [[file.path, file.declared_name]] : [];
  }));
  const recorded = new Map<string, string>();
  for (const [id, launch] of [...launches].sort(([, a], [, b]) => (a.created ?? "").localeCompare(b.created ?? ""))) {
    const path = launch.file_now ?? launch.launched_file;
    if (path) recorded.set(path, missionNameOf(id));
  }
  // A mission's ring is in its mission's colour: its dot's, else (its file gone) the type its launches give.
  const colours = new Map(graph.nodes.flatMap((node): [string, string | undefined][] => {
    const file = fileData(node);
    return file?.kind === "mission" ? [[file.path, KIND_COLOURS[kindGroup(node)]]] : [];
  }));
  const launchedTypes = new Map<string, Set<boolean>>();
  for (const launch of launches.values()) {
    const path = launch.file_now ?? launch.launched_file;
    if (path && !colours.has(path)) launchedTypes.set(path, (launchedTypes.get(path) ?? new Set()).add(launch.source_missions.length > 0));
  }
  for (const [path, analyses] of launchedTypes) {
    colours.set(path, KIND_COLOURS[analyses.size > 1 ? "Mixed missions" : analyses.has(true) ? "Analysis missions" : "Training missions"]);
  }
  const missionStep = (path: string): GroupStep => {
    const colour = colours.get(path);
    // Its own ring also round one launch and nothing else (a session file launched by itself, an analysis from a
    // launch's page: no mission file's dot beside the launch), as a mission with a file has.
    return { key: missionRingId(path), name: missionName(path, declared.get(path), recorded.get(path)), least: 2, apart: true,
      tier: KINDS.mission!.tier!, ...(colour === undefined ? {} : { colour }) };
  };
  return {
    campaign: campaignStep,
    folder: folderSteps,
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
      const analysis = launch.source_missions.length > 0;
      return [{ key: launchRingId(id), name: launchName(id, analysis), least: 3, tier: KINDS.launch!.tier!,
        colour: KIND_COLOURS[analysis ? "Analysis launches" : "Launches"]! }];
    },
  };
}

/** What the reader calls each kind of ring. */
const RING_NAMES = { campaign: "Campaigns", folder: "Folders", mission: "Missions", launch: "Launches" };
/** Each kind of ring's colour, the same in every campaign: campaigns a pale pearl frame, folders orchid (sessions'
 * family); a mission's or a launch's ring takes its dot's colour (`RING_SWATCHES`), else these (checked apart on the
 * neon ground, colour-blind too, with every colour a ring takes). */
export const RING_KIND_COLOURS = { campaign: "#e8e8f0", folder: "#cd74b9", mission: KIND_COLOURS["Training missions"]!,
  launch: KIND_COLOURS.Launches! };
/** A mission's colour by its kind, as its dot and ring are drawn (the mission page's ring too). */
export function missionKindColour(kind: "training" | "analysis" | "mixed"): string {
  return KIND_COLOURS[{ training: "Training missions", analysis: "Analysis missions", mixed: "Mixed missions" }[kind]]!;
}
/** The colours mission and launch rings take, their dots' (View's key). */
const RING_SWATCHES = {
  mission: ["Training missions", "Analysis missions", "Mixed missions"].map((group) => KIND_COLOURS[group]!),
  launch: ["Launches", "Analysis launches"].map((group) => KIND_COLOURS[group]!),
};

/** The states a launch or an experiment may be in, grouped as the reader looks for them: by their badges' tones. */
const STATES: { name: string; tone: StateTone }[] = [
  { name: "Running", tone: "blue" }, { name: "Waiting", tone: "yellow" }, { name: "Failed", tone: "red" },
  { name: "Partly failed", tone: "red" }, { name: "Done", tone: "green" }, { name: "Stopped", tone: "orange" },
];

/** A launch with some experiments done and the others failed. */
const PARTLY_FAILED = "partly_failed";

/** The tone of a launch's or an experiment's state; null for a file, or before it was observed. */
function toneOf(node: GraphNode): StateTone | null {
  const state = stateOf(node);
  return state === null ? null : stateTone(state);
}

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

/** A tag as the graph shows it: its name (said on hover). */
export interface ShownTag {
  name: string;
}

/** Home's style for `graph` (its rings read the graph's launches); `tags`: each node's tags, by its id (said on
 * hover). */
export function homeGraphStyle(graph: Graph, tags: ReadonlyMap<string, readonly ShownTag[]> = new Map()): GraphStyle {
  const tagged = (node: GraphNode) => tags.get(node.id) ?? [];
  return {
    kinds: KINDS,
    relations: RELATIONS,
    colourings: {
      kind: kindGroup,
    },
    colourOrders: { kind: Object.keys(KIND_COLOURS) },
    colours: { kind: KIND_COLOURS },
    groupings: ringKindsOf(graph),
    ringNames: RING_NAMES,
    ringColours: RING_KIND_COLOURS,
    ringSwatches: RING_SWATCHES,
    name: nameOf,
    what: kindName,
    // An experiment is its state's colour all over; a launch says its state at its middle (it has its kind's colour).
    ownTones: { kind: (node) => (experimentData(node) ? toneOf(node) : null) },
    centreDot: (node) => {
      if (experimentData(node)) return null;
      const state = stateOf(node);
      // Some experiments done, the others failed: half each.
      return state === null ? null : state === PARTLY_FAILED ? ["green", "red"] as const : stateTone(state);
    },
    busy: (node) => stateGroup(node) === "Running",
    states: { groups: STATES, of: stateGroup, under: (node) => { const experiment = experimentData(node); return experiment ? launchNodeId(experiment.launch) : null; } },
    says: (node) => {
      const own = tagged(node);
      return own.length === 0 ? says(node) : [...says(node), `tags: ${own.map((tag) => tag.name).join(", ")}`];
    },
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
    // Every kind of ring at first: the map is for seeing where a page is among the rest.
    ringsAtFirst: Object.keys(style.groupings ?? {}),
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
