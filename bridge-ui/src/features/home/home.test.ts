import { describe, expect, test } from "vitest";

import { drawnGraph, firstReading, type Graph, type GraphNode } from "../../ui/graphs";
import { homeGraphStyle, mapStyle, NOT_LAUNCHED, RING_KIND_COLOURS } from "./homeGraphStyle";
import { launchedAt } from "../launches/launchIds";
import { experimentNodeId, launchRingId, missionRingId, pageOf } from "./pages";

/** As the bridge serves them for a repository with campaigns (`/graphs/file-and-launch`). */
const KINDS = ["session", "fragment", "mission", "project", "requirements", "other", "missing", "campaign", "launch", "missing_launch", "experiment"];
const RELATIONS = ["includes", "runs", "uses_project", "installs", "launched_from", "runs_after", "analyses", "experiment_of"];

function file(path: string, kind: string, more: { campaign?: string | null; shared?: boolean; problem?: string | null; subfolder?: string } = {}):
  GraphNode {
  return {
    id: `file:${path}`, kind, label: path,
    data: { type: "file", path, kind, problem: more.problem ?? null, session_type: null, modified: null, runs_session_types: null, declared_name: null,
      campaign: more.campaign ?? null, shared: more.shared ?? false, subfolder: more.subfolder ?? "" },
  };
}

function launch(id: string, created: string, state: string | null, more: { campaign?: string | null; error?: string | null } = {}): GraphNode {
  return {
    id: `launch:${id}`, kind: "launch", label: id,
    data: {
      type: "launch", mission: id, created, host: null, launched_with_host: "gpu-box", batch_dir: null, description: null,
      experiment_count: 1, status: "submitted", error: more.error ?? null, origin: "local", submitted_from: null, now: null, state,
      active: state === "running", experiment_states: null, problem: null, launch_notice: null, attempts: [], campaign: more.campaign ?? null,
      source_missions: [], observed_at: null, state_is_final: false, launched_file: null, file_now: null, mission_file_version: null,
      one_session_file: null, session_values: null, trained_from: [],
    },
  };
}

const GRAPH: Graph = {
  kinds: KINDS, relations: RELATIONS,
  nodes: [
    file("campaigns/vit/missions/sweep.yaml", "mission", { campaign: "vit" }),
    file("campaigns/vit/sessions/small.yaml", "session", { campaign: "vit" }),
    file("shared-components/optimizer.yaml", "fragment", { shared: true }),
    file("sessions/old.yaml", "session", { problem: "no such component: Adam" }),
    file("naavik-project.yaml", "project"),
    launch("sweep-1", "2026-12-16T09:00:00Z", "completed", { campaign: "vit" }),
    launch("sweep-2", "2026-12-17T09:00:00Z", "running", { campaign: "vit" }),
    { id: "launch:train-0", kind: "missing_launch", label: "train-0", data: null },
  ],
  edges: [
    { source: "file:campaigns/vit/missions/sweep.yaml", target: "file:campaigns/vit/sessions/small.yaml", relation: "runs" },
    { source: "launch:sweep-1", target: "file:campaigns/vit/missions/sweep.yaml", relation: "launched_from" },
    { source: "launch:sweep-2", target: "file:campaigns/vit/missions/sweep.yaml", relation: "launched_from" },
    { source: "launch:sweep-2", target: "launch:train-0", relation: "analyses" },
  ],
  problems: [],
};

const node = (id: string) => GRAPH.nodes.find((each) => each.id === id)!;

describe("Home's graph style", () => {
  const style = homeGraphStyle(GRAPH);

  test("every kind and relation the bridge serves is styled; launches and the project's own files are hidden at first", () => {
    expect(KINDS.filter((kind) => !(kind in style.kinds))).toEqual([]);
    expect(RELATIONS.filter((relation) => !(relation in style.relations))).toEqual([]);
    expect(firstReading(style).kinds.sort()).toEqual(["fragment", "missing", "mission", "other", "session"]);
  });

  test("dots are coloured by kind at first, each its own colour in every repository, else by the state of the newest launch (the rings say "
    + "the campaign)", () => {
    expect(Object.keys(style.colourings)).toEqual(["kind", "newest launch"]);
    const colours = Object.values(style.colours!.kind!);
    expect(new Set(colours).size).toBe(colours.length);
    const { kind } = style.colourings;
    expect(kind!(node("file:shared-components/optimizer.yaml"))).toBe("Shared components");
    const newest = style.colourings["newest launch"]!;
    expect(["file:campaigns/vit/missions/sweep.yaml", "file:campaigns/vit/sessions/small.yaml", "launch:sweep-1"].map((id) => newest(node(id))))
      .toEqual(["running", NOT_LAUNCHED, "completed"]);
  });

  test("the map rings with every kind but session types at first, Home with campaigns only", () => {
    expect(firstReading(mapStyle(GRAPH)).rings).toEqual(Object.keys(style.groupings!).filter((kind) => kind !== "sessionType"));
    expect(firstReading(style).rings).toEqual(["campaign"]);
  });

  test("dots are ringed by campaign at first, a shared component and a file in no campaign in none; else by folder too", () => {
    expect(Object.keys(style.groupings!)).toEqual(["campaign", "folder", "sessionType", "mission", "launch"]);
    expect(firstReading(style).rings).toEqual(["campaign"]);
    const { campaign, folder } = style.groupings!;
    expect(["file:campaigns/vit/missions/sweep.yaml", "file:shared-components/optimizer.yaml", "file:sessions/old.yaml", "launch:sweep-1",
      "launch:train-0"].map((id) => campaign!(node(id)).map((step) => step.name))).toEqual([["vit"], [], [], ["vit"], []]);

    const session = file("campaigns/vit/sessions/tuning/deep/small.yaml", "session", { campaign: "vit", subfolder: "tuning/deep" });
    const component = file("campaigns/vit/shared-components/tuning/deep/adam.yaml", "fragment", { campaign: "vit", subfolder: "tuning/deep" });
    const elsewhere = file("campaigns/bert/sessions/tuning/base.yaml", "session", { campaign: "bert", subfolder: "tuning" });
    const outside = file("configs/tuning/demo.yaml", "session", { subfolder: "tuning" });
    expect(folder!(session).map((step) => step.name)).toEqual(["tuning", "deep"]);
    // A session and the component made for it, in mirrored folders, are in one ring; a folder of the same name elsewhere is another.
    expect(folder!(component)).toEqual(folder!(session));
    expect(folder!(elsewhere)[0]!.key).not.toBe(folder!(session)[0]!.key);
    expect(folder!(outside).map((step) => step.name)).toEqual(["tuning"]);
    expect(folder!(outside)[0]!.key).not.toBe(folder!(elsewhere)[0]!.key);
    expect(folder!(node("launch:sweep-1"))).toEqual([]);
    expect(folder!(node("file:campaigns/vit/missions/sweep.yaml"))).toEqual([]);
  });

  test("missions ring a mission file, its launches and their experiments; launches ring themselves and their experiments", () => {
    const sweep = file("campaigns/vit/missions/sweep.yaml", "mission", { campaign: "vit" });
    const probe = file("campaigns/vit/missions/probe.yaml", "mission", { campaign: "vit" });
    const small = file("campaigns/vit/sessions/small.yaml", "session", { campaign: "vit" });
    const shared = file("shared-components/optimizer.yaml", "fragment", { shared: true });
    const made = (id: string, launched: string, now: string | null, sources: string[] = []): GraphNode => {
      const node = launch(id, "2026-12-07T05:57:00Z", "completed", { campaign: "vit" });
      return { ...node, data: { ...node.data, launched_file: launched, file_now: now, source_missions: sources } as GraphNode["data"] };
    };
    const [TRAIN, PROBE, OLD] = ["sweep-20261207T055700Z-0123456789ab", "probe-20261208T091000Z-0123456789ab", "old-20261201T080000Z-0123456789ab"];
    const training = made(TRAIN, sweep.id.slice(5), sweep.id.slice(5));
    // An analysis is in its own analysis mission's ring; a launch whose file is gone, under the name it recorded.
    const analysis = made(PROBE, probe.id.slice(5), probe.id.slice(5), [TRAIN]);
    const gone = made(OLD, "campaigns/vit/missions/old.yaml", null);
    const experiment: GraphNode = { id: experimentNodeId(TRAIN, "a/000"), kind: "experiment", label: "a/000",
      data: { type: "experiment", launch: TRAIN, campaign: "vit", name: "a/000", values: "", state: "done" } };
    const { groupings, ringNames } = homeGraphStyle({ ...GRAPH, nodes: [sweep, probe, small, shared, training, analysis, gone, experiment], edges: [] });
    expect(ringNames).toEqual({ campaign: "Campaigns", folder: "Folders", sessionType: "Session types", mission: "Missions", launch: "Launches" });
    const { mission, launch: ofLaunch } = groupings!;
    const named = (steps: { key: string; name: string }[]) => steps.map(({ key, name }) => [key, name]);
    expect(named(mission!(sweep))).toEqual([[missionRingId("campaigns/vit/missions/sweep.yaml"), "sweep"]]);
    expect([training, experiment].map((each) => named(mission!(each)))).toEqual([named(mission!(sweep)), named(mission!(sweep))]);
    expect(named(mission!(analysis))).toEqual([[missionRingId("campaigns/vit/missions/probe.yaml"), "probe"]]);
    expect(named(mission!(gone))).toEqual([[missionRingId("campaigns/vit/missions/old.yaml"), "old"]]);
    expect([small, shared].map((each) => mission!(each))).toEqual([[], []]);

    expect(named(ofLaunch!(training))).toEqual([[launchRingId(TRAIN), `Launch ${launchedAt(TRAIN)}`]]);
    expect(named(ofLaunch!(experiment))).toEqual(named(ofLaunch!(training)));
    expect(named(ofLaunch!(analysis))).toEqual([[launchRingId(PROBE), `Analysis ${launchedAt(PROBE)}`]]);
    // Drawn round a launch with two experiments or more.
    expect(ofLaunch!(training)[0]!.least).toBe(3);
    expect([sweep, small].map((each) => ofLaunch!(each))).toEqual([[], []]);
  });

  test("session types ring a campaign's training sessions and its analysis sessions, in their folder's ring when folders are ringed too", () => {
    const session = (name: string, type: string, subfolder = "", campaign: string | null = "vit"): GraphNode => {
      const made = file(`campaigns/vit/sessions/${subfolder}${subfolder ? "/" : ""}${name}.yaml`, "session", { campaign, subfolder });
      return { ...made, data: { ...made.data, session_type: type } as GraphNode["data"] };
    };
    const nodes = [session("train-a", "training", "tuning"), session("train-b", "training", "tuning"), session("probe-a", "analysis", "tuning"),
      session("train-c", "training"), session("probe-b", "analysis"), session("lone", "training", "", null),
      file("shared-components/optimizer.yaml", "fragment", { shared: true })];
    const graph: Graph = { ...GRAPH, nodes, edges: [] };
    const sessions = homeGraphStyle(graph);
    /** Each ring's name with the sessions in it, and the ring it is in. */
    const ringed = (rings: string[]) => {
      const { scene } = drawnGraph(graph, sessions, { ...firstReading(sessions), rings });
      const names = new Map(scene.rings.map((ring) => [ring.id, ring.name]));
      return scene.rings.map((ring) => [ring.name, ring.parent === null ? null : names.get(ring.parent),
        scene.dots.filter((dot) => dot.rings.includes(ring.id)).map((dot) => dot.id.replace(/^.*\//, "").replace(".yaml", "")).sort()]);
    };
    expect(firstReading(sessions).rings).not.toContain("sessionType");
    expect(ringed(["campaign", "sessionType"])).toEqual([
      ["vit", null, ["probe-a", "probe-b", "train-a", "train-b", "train-c"]],
      ["Training sessions", "vit", ["train-a", "train-b", "train-c"]],
      ["Analysis sessions", "vit", ["probe-a", "probe-b"]],
    ]);
    // In a folder holding both, its training sessions are ringed; one session alone is not.
    expect(ringed(["campaign", "folder", "sessionType"])).toEqual([
      ["vit", null, ["probe-a", "probe-b", "train-a", "train-b", "train-c"]],
      ["tuning", "vit", ["probe-a", "train-a", "train-b"]],
      ["Training sessions", "tuning", ["train-a", "train-b"]],
    ]);
    expect(sessions.ringColours!.sessionType).toBe(RING_KIND_COLOURS.sessionType);
  });

  test("tiers put the project's own files at the top, then shared components, sessions, missions, launches, and experiments last", () => {
    const tier = (kind: string) => style.kinds[kind]!.tier!;
    const down = ["project", "fragment", "session", "mission", "launch", "experiment"].map(tier);
    expect(down).toEqual([...down].sort((a, b) => a - b));
    expect(new Set(down).size).toBe(6);
    expect([tier("other"), tier("missing"), tier("missing_launch"), tier("requirements"), tier("campaign")]).toEqual([tier("fragment"),
      tier("fragment"), tier("launch"), tier("project"), tier("project")]);
  });

  test("missions, sessions and launches are coloured by their type too, which hover and the list say in words", () => {
    const typed = (path: string, kind: "session" | "mission", types: string[] | null): GraphNode => {
      const made = file(path, kind);
      return { ...made, data: { ...made.data, ...(kind === "session" ? { session_type: types?.[0] ?? null } : { runs_session_types: types }) } as GraphNode["data"] };
    };
    const analysis = launch("probe-1", "2026-12-18T09:00:00Z", "completed");
    const nodes: [GraphNode, string, string][] = [
      [typed("a.yaml", "mission", ["training"]), "Training missions", "training mission"],
      [typed("b.yaml", "mission", ["analysis"]), "Analysis missions", "analysis mission"],
      [typed("c.yaml", "mission", ["analysis", "training"]), "Mixed missions", "mixed mission"],
      [typed("d.yaml", "mission", null), "Missions, type not known", "mission"],
      [typed("e.yaml", "session", ["training"]), "Training sessions", "training session"],
      [typed("f.yaml", "session", ["analysis"]), "Analysis sessions", "analysis session"],
      [typed("g.yaml", "session", null), "Sessions, type not known", "session"],
      [{ ...analysis, data: { ...analysis.data, source_missions: ["sweep-1"] } as GraphNode["data"] }, "Analysis launches", "analysis launch"],
      [analysis, "Launches", "launch"],
    ];
    expect(nodes.map(([each]) => [style.colourings.kind!(each), style.what!(each)])).toEqual(nodes.map(([, group, what]) => [group, what]));
    const known = nodes.map(([, group]) => group).filter((group) => !group.includes("not known"));
    expect(known.filter((group) => !(group in style.colours!.kind!))).toEqual([]);
    expect(style.says(nodes[7]![0])).toContain("analysis launch");
  });

  test("an experiment has its state at its middle, its launch's campaign's ring, and opens its page", () => {
    const experiment = (name: string, state: string | null): GraphNode => ({ id: experimentNodeId("sweep-1", name), kind: "experiment", label: name,
      data: { type: "experiment", launch: "sweep-1", campaign: "vit", name, values: "lr=0.1", state } });
    const failed = experiment("main/a/000", "failed (exit 1)");
    expect([style.centreDot!(failed), style.centreDot!(experiment("main/a/001", null))]).toEqual(["red", null]);
    expect([style.name(failed), style.groupings!.campaign!(failed).map((step) => step.name)]).toEqual(["a/000", ["vit"]]);
    expect(style.says(failed)).toEqual(["main/a/000", "experiment of sweep-1", "failed (exit 1)", "lr=0.1"]);
    expect(pageOf(failed)).toEqual({ to: "/launches/$launch/experiments/$", params: { launch: "sweep-1", _splat: "main/a/000" } });
  });

  test("a launch's dot has its state's tone at its middle, as its state's badge; a file's and a launch not here have none", () => {
    expect(["launch:sweep-1", "launch:sweep-2", "launch:train-0", "file:campaigns/vit/missions/sweep.yaml"]
      .map((id) => style.centreDot!(node(id)))).toEqual(["green", "blue", null, null]);
  });

  test("launches and experiments are found by their state; one whose state is not known is in no group", () => {
    const { states } = homeGraphStyle(GRAPH);
    const launch = GRAPH.nodes.find((each) => each.data?.type === "launch")!;
    const groupOf = (state: string | null) => states!.of({ ...launch, data: { ...launch.data, state } as GraphNode["data"] });
    const groups = { Running: ["running", "launching"], Waiting: ["pending", "submitted", "not submitted yet", "not_submitted"],
      Failed: ["failed", "failed (exit 1)", "timeout"], "Partly failed": ["partly_failed"], Done: ["completed", "done"],
      Stopped: ["cancelled", "interrupted", "preempted"] };
    for (const [group, all] of Object.entries(groups)) for (const state of all) expect([state, groupOf(state)]).toEqual([state, group]);
    expect(states!.groups.map((group) => group.name)).toEqual(Object.keys(groups));
    for (const state of ["unknown", "cancel failed"]) expect([state, groupOf(state)]).toEqual([state, null]);
    expect(states!.of(GRAPH.nodes.find((each) => each.data?.type === "file")!)).toBeNull();
  });

  test("a launch with some experiments done and others failed is partly failed: its own state, after Failed, its middle half green and half red", () => {
    const { states, centreDot } = homeGraphStyle(GRAPH);
    const launch = GRAPH.nodes.find((each) => each.data?.type === "launch")!;
    const partly = { ...launch, data: { ...launch.data, state: "partly_failed" } as GraphNode["data"] };
    expect(states!.of(partly)).toBe("Partly failed");
    const names = states!.groups.map((group) => group.name);
    expect(names.indexOf("Partly failed")).toBe(names.indexOf("Failed") + 1);
    expect(states!.groups.find((group) => group.name === "Partly failed")!.tone).toBe("red");
    expect(centreDot!(partly)).toEqual(["green", "red"]);
  });

  test("an experiment is under its launch, kept while it is when other states are hidden; a launch is under nothing", () => {
    const { states } = homeGraphStyle(GRAPH);
    const experiment: GraphNode = { id: experimentNodeId("sweep-1", "main/a/000"), kind: "experiment", label: "main/a/000",
      data: { type: "experiment", launch: "sweep-1", campaign: "vit", name: "main/a/000", values: "", state: "done" } };
    const launch = GRAPH.nodes.find((each) => each.data?.type === "launch")!;
    expect(states!.under!(experiment)).toBe("launch:sweep-1");
    expect(states!.under!(launch)).toBeNull();
  });

  test("a file's dot is named by its file name, a launch's by its ID", () => {
    expect(style.name(node("file:campaigns/vit/sessions/small.yaml"))).toBe("small.yaml");
    expect(style.name(node("launch:sweep-1"))).toBe("sweep-1");
  });

  test("a dot says what it is, where it is and how it stands; one with a problem is circled in red", () => {
    expect(style.says(node("file:sessions/old.yaml"))).toEqual(["sessions/old.yaml", "session · in no campaign", "no such component: Adam"]);
    expect(style.says(node("file:shared-components/optimizer.yaml"))).toEqual(["shared-components/optimizer.yaml",
      "shared component · shared by every campaign"]);
    expect(style.says(node("launch:sweep-2")).slice(0, 2)).toEqual(["sweep-2", "running on gpu-box"]);
    expect(style.says(node("launch:train-0"))).toEqual(["train-0", "launch not on this machine"]);
    expect(GRAPH.nodes.filter((each) => style.wrong(each)).map((each) => each.id)).toEqual(["file:sessions/old.yaml"]);
  });
});

test("a node opens its own page; something not there opens none", () => {
  expect(pageOf(node("file:campaigns/vit/missions/sweep.yaml"))).toEqual({ to: "/missions/$", params: { _splat: "campaigns/vit/missions/sweep.yaml" } });
  expect(pageOf(node("file:campaigns/vit/sessions/small.yaml"))?.to).toBe("/sessions/$");
  expect(pageOf(node("file:shared-components/optimizer.yaml"))?.to).toBe("/component-files/$");
  expect(pageOf(node("file:naavik-project.yaml"))?.to).toBe("/configs/$");
  expect(pageOf(node("launch:sweep-1"))).toEqual({ to: "/launches/$launch", params: { launch: "sweep-1" } });
  expect(pageOf(node("launch:train-0"))).toBeNull();
  expect(pageOf(file("gone.yaml", "missing"))).toBeNull();
});

test("each kind of ring has its colour, the same in every campaign, each kind's apart", () => {
  expect(homeGraphStyle(GRAPH).ringColours).toEqual(RING_KIND_COLOURS);
  expect(Object.keys(RING_KIND_COLOURS)).toEqual(Object.keys(homeGraphStyle(GRAPH).groupings!));
  expect(new Set(Object.values(RING_KIND_COLOURS)).size).toBe(Object.keys(RING_KIND_COLOURS).length);
});
