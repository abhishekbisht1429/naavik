import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { fakeGraphRenderer, firstReading, type Graph, GRAPH_SETTINGS_KEY, type GraphNode, GraphRenderersContext, type GraphStyle, type GroupStep,
  NetworkGraph } from ".";
import { dotColour, ringColour, TONE_COLOURS } from "./look";
import { drawnGraph, ringKindColours } from "./model";
import { DEFAULT_FORCES } from "./scene";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function node(id: string, kind: string, campaign: string | null = null, folders = "") {
  return { id, kind, label: id.replace(/^\w+:/, ""), data: null, campaign, folders };
}

/** A mission running two sessions (in folder tuning/), one including a shared file, a launch made from the mission, a lone
 * session in another campaign, and a missing file. */
const NODES = [
  node("file:sweep.yaml", "mission", "vit"), node("file:small.yaml", "session", "vit", "tuning/deep"),
  node("file:large.yaml", "session", "vit", "tuning/deep"), node("file:optimizer.yaml", "fragment", null),
  node("file:lone.yaml", "session", "bert"), node("launch:sweep-1", "launch", "vit"), node("file:gone.yaml", "missing", "vit", "tuning"),
];

const GRAPH: Graph = {
  kinds: ["mission", "session", "fragment", "missing", "launch", "project"],
  relations: ["runs", "includes", "launched_from"],
  nodes: NODES.map(({ campaign: _, folders: __, ...rest }) => rest),
  edges: [
    { source: "file:sweep.yaml", target: "file:small.yaml", relation: "runs" },
    { source: "file:sweep.yaml", target: "file:large.yaml", relation: "runs" },
    { source: "file:small.yaml", target: "file:optimizer.yaml", relation: "includes" },
    { source: "file:large.yaml", target: "file:gone.yaml", relation: "includes" },
    { source: "launch:sweep-1", target: "file:sweep.yaml", relation: "launched_from" },
  ],
  problems: [],
};

const OF = new Map(NODES.map((each) => [each.id, each]));
const CAMPAIGN = new Map(NODES.map((each) => [each.id, each.campaign ?? "shared"]));

function campaignStep(id: string): GroupStep[] {
  const campaign = OF.get(id)!.campaign;
  return campaign ? [{ key: campaign, name: campaign }] : [];
}

const STYLE: GraphStyle = {
  kinds: {
    mission: { name: ["mission", "Missions"], shown: true, tier: 1 },
    session: { name: ["session", "Sessions"], shown: true, tier: 2 },
    fragment: { name: ["shared component", "Shared components"], shown: true, tier: 3 },
    missing: { name: ["missing file", "Missing files"], shown: true, dashed: true },
    launch: { name: ["launch", "Launches"], shown: false, tier: 0 },
    project: { name: ["project file", "Project files"], shown: false },
  },
  relations: { runs: { says: "runs" }, includes: { says: "includes" }, launched_from: { says: "launched from", dashed: true } },
  colourings: { campaign: (each) => CAMPAIGN.get(each.id)!, kind: (each) => each.kind },
  groupings: {
    campaign: (each) => campaignStep(each.id),
    folder: (each) => {
      const folders = OF.get(each.id)!.folders.split("/").filter(Boolean);
      return [...campaignStep(each.id), ...folders.map((_, at) => ({ key: folders.slice(0, at + 1).join("/"), name: folders[at]! }))];
    },
  },
  name: (each) => each.label.replace(/\.yaml$/, ""),
  centreDot: (each) => (each.kind === "launch" ? "green" : null),
  says: (each) => [each.label, each.kind],
  wrong: (each) => each.kind === "missing",
};

const dotsOf = (reading = firstReading(STYLE)) => new Map(drawnGraph(GRAPH, STYLE, reading).scene.dots.map((dot) => [dot.id, dot]));
/** The dots with launches shown too. */
const launches = () => dotsOf({ ...firstReading(STYLE), kinds: [...firstReading(STYLE).kinds, "launch"] });

describe("the model", () => {
  test("only the kinds the style shows at first are drawn, with the lines between them", () => {
    const { scene, kinds } = drawnGraph(GRAPH, STYLE, firstReading(STYLE));
    expect(scene.dots.map((dot) => dot.id)).not.toContain("launch:sweep-1");
    expect(scene.lines.map((line) => line.says)).toEqual(["runs", "runs", "includes", "includes"]);
    expect(kinds).toEqual([
      { kind: "mission", name: "Missions", count: 1, shown: true }, { kind: "session", name: "Sessions", count: 3, shown: true },
      { kind: "fragment", name: "Shared components", count: 1, shown: true }, { kind: "missing", name: "Missing files", count: 1, shown: true },
      { kind: "launch", name: "Launches", count: 1, shown: false },
    ]);
  });

  test("a graph with a kind or relation its style does not style is refused", () => {
    expect(() => drawnGraph({ ...GRAPH, kinds: [...GRAPH.kinds, "requirements"], relations: [...GRAPH.relations, "installs"] }, STYLE,
      firstReading(STYLE))).toThrow("the graph's style has no kind requirements, relation installs");
  });

  test("a dot of a kind with a tier is larger the more lies under it, to a most; dashed as its kind says; circled when something is wrong with it", () => {
    const dots = dotsOf();
    expect(dots.get("file:lone.yaml")!.size).toBe(8);
    // The mission over two sessions and the file one of them includes; that session over the file; the file over nothing.
    expect(dots.get("file:sweep.yaml")!.size).toBeGreaterThan(dots.get("file:small.yaml")!.size);
    expect(dots.get("file:small.yaml")!.size).toBeGreaterThan(dots.get("file:optimizer.yaml")!.size);
    expect(dots.get("file:optimizer.yaml")!.size).toBe(dots.get("file:lone.yaml")!.size);
    // The launch (tier 0 here) over the mission and all under it.
    expect(launches().get("launch:sweep-1")!.size).toBeGreaterThan(launches().get("file:sweep.yaml")!.size);
    expect(dots.get("file:sweep.yaml")).toMatchObject({ dashed: false, wrong: false, name: "sweep", says: ["sweep.yaml", "mission"] });
    expect(dots.get("file:gone.yaml")).toMatchObject({ dashed: true, wrong: true });
    const sizeOver = (count: number) => {
      const sessions = Array.from({ length: count }, (_, at) => ({ id: `file:s${at}.yaml`, kind: "session", label: `s${at}.yaml`, data: null }));
      const wide: Graph = { ...GRAPH, nodes: [...GRAPH.nodes, ...sessions],
        edges: sessions.map((session) => ({ source: "file:sweep.yaml", target: session.id, relation: "runs" })) };
      // No rings: the style's rings know only the graph's own nodes.
      return drawnGraph(wide, STYLE, { ...firstReading(STYLE), rings: [] }).scene.dots.find((dot) => dot.id === "file:sweep.yaml")!.size;
    };
    expect(sizeOver(20)).toBeGreaterThan(sizeOver(10));
    expect(sizeOver(4000)).toBe(sizeOver(8000));
  });

  test("a dot is never smaller than one under it it reaches, and what lies under it is counted once, as shown, tiers on or off", () => {
    const withLaunches = launches();
    const reaches: [string, string][] = [["launch:sweep-1", "file:sweep.yaml"], ["file:sweep.yaml", "file:small.yaml"],
      ["file:sweep.yaml", "file:optimizer.yaml"], ["file:small.yaml", "file:optimizer.yaml"]];
    for (const [up, below] of reaches) expect(withLaunches.get(up)!.size, `${up} over ${below}`).toBeGreaterThanOrEqual(withLaunches.get(below)!.size);
    // Both sessions including the file: it is under the mission once.
    const twice: Graph = { ...GRAPH, edges: [...GRAPH.edges, { source: "file:large.yaml", target: "file:optimizer.yaml", relation: "includes" }] };
    expect(drawnGraph(twice, STYLE, firstReading(STYLE)).scene.dots.find((dot) => dot.id === "file:sweep.yaml")!.size)
      .toBe(dotsOf().get("file:sweep.yaml")!.size);
    // Sessions hidden: the mission has nothing under it in sight.
    const noSessions = { ...firstReading(STYLE), kinds: firstReading(STYLE).kinds.filter((kind) => kind !== "session") };
    expect(dotsOf(noSessions).get("file:sweep.yaml")!.size).toBe(dotsOf().get("file:lone.yaml")!.size);
    const sizes = (tiers: boolean) => [...dotsOf({ ...firstReading(STYLE), tiers }).values()].map((dot) => [dot.id, dot.size]);
    expect(sizes(true)).toEqual(sizes(false));
  });

  test("a dot of a kind with no tier is larger the more lines it has, to a most", () => {
    const gone = (extra: number) => {
      const edges = Array.from({ length: extra }, (_, at) => ({ source: `file:s${at}.yaml`, target: "file:gone.yaml", relation: "includes" }));
      const sessions = Array.from({ length: extra }, (_, at) => ({ id: `file:s${at}.yaml`, kind: "session", label: `s${at}.yaml`, data: null }));
      const graph: Graph = { ...GRAPH, nodes: [...GRAPH.nodes, ...sessions], edges: [...GRAPH.edges, ...edges] };
      return drawnGraph(graph, STYLE, { ...firstReading(STYLE), rings: [] }).scene.dots.find((dot) => dot.id === "file:gone.yaml")!.size;
    };
    expect(gone(0)).toBe(9);
    expect(gone(3)).toBeGreaterThan(gone(0));
    expect(gone(400)).toBe(gone(800));
  });

  test("a dot has a small dot at its middle in the tone its style gives it, else none", () => {
    expect(launches().get("launch:sweep-1")!.centreDot).toBe(TONE_COLOURS.green);
    expect(launches().get("file:sweep.yaml")!.centreDot).toBeNull();
    const { centreDot: _, ...plain } = STYLE;
    expect([...drawnGraph(GRAPH, plain, { ...firstReading(plain), kinds: [...firstReading(plain).kinds, "launch"] }).scene.dots]
      .every((dot) => dot.centreDot === null)).toBe(true);
  });

  test("a dot's small middle dot may be two halves, left and right, in the tones its style gives them", () => {
    const halves: GraphStyle = { ...STYLE, centreDot: (each) => (each.kind === "launch" ? ["green", "red"] : null) };
    const { scene } = drawnGraph(GRAPH, halves, { ...firstReading(halves), kinds: [...firstReading(halves).kinds, "launch"] });
    expect(scene.dots.find((dot) => dot.id === "launch:sweep-1")!.centreDot).toEqual([TONE_COLOURS.green, TONE_COLOURS.red]);
    expect(scene.dots.find((dot) => dot.id === "file:sweep.yaml")!.centreDot).toBeNull();
  });

  test("names are written only for the lit dots, unless every name is asked for", () => {
    expect([...dotsOf().values()].filter((dot) => dot.named)).toEqual([]);
    expect([...dotsOf({ ...firstReading(STYLE), selected: "file:small.yaml" }).values()].filter((dot) => dot.named).map((dot) => dot.id))
      .toEqual(["file:small.yaml"]);
    expect([...dotsOf({ ...firstReading(STYLE), allNames: true }).values()].every((dot) => dot.named)).toBe(true);
  });

  test("the search lights the dots it matches and dims the rest, with their lines; a selection alone dims nothing", () => {
    const { scene } = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), search: "SMALL" });
    expect(scene.dots.filter((dot) => dot.lit).map((dot) => dot.id)).toEqual(["file:small.yaml"]);
    expect(scene.dots.filter((dot) => !dot.dimmed).map((dot) => dot.id)).toEqual(["file:small.yaml"]);
    expect(scene.lines.every((line) => line.dimmed)).toBe(true);
    expect([...dotsOf({ ...firstReading(STYLE), selected: "file:small.yaml" }).values()].some((dot) => dot.dimmed)).toBe(false);
  });

  test("colour groups keep their colours when one is hidden, and the legend counts the kinds shown", () => {
    const first = drawnGraph(GRAPH, STYLE, firstReading(STYLE));
    const hidden = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), hiddenGroups: ["vit"] });
    expect(first.legend).toEqual([
      { name: "vit", colour: dotColour(0), count: 4, hidden: false }, { name: "shared", colour: dotColour(1), count: 1, hidden: false },
      { name: "bert", colour: dotColour(2), count: 1, hidden: false },
    ]);
    expect(hidden.scene.dots.map((dot) => [dot.id, dot.colour])).toEqual([["file:optimizer.yaml", dotColour(1)], ["file:lone.yaml", dotColour(2)]]);
    expect(hidden.legend[0]).toMatchObject({ name: "vit", hidden: true });
  });

  test("a colouring's order gives its groups their colours, whatever the graph has first", () => {
    const style = { ...STYLE, colourOrders: { kind: ["session", "mission"] } };
    const { legend } = drawnGraph(GRAPH, style, { ...firstReading(style), colouring: "kind" });
    expect(legend.slice(0, 3).map((group) => [group.name, group.colour])).toEqual([
      ["session", dotColour(0)], ["mission", dotColour(1)], ["fragment", dotColour(2)]]);
  });

  test("a group has the colour its style gives it, the rest theirs by their order", () => {
    const style = { ...STYLE, colourOrders: { kind: ["session", "mission"] }, colours: { kind: { mission: "#123456" } } };
    const { legend } = drawnGraph(GRAPH, style, { ...firstReading(style), colouring: "kind" });
    expect(legend.slice(0, 2).map((group) => [group.name, group.colour])).toEqual([["session", dotColour(0)], ["mission", "#123456"]]);
  });

  test("the states chosen light their dots and dim the rest, moving and hiding none, with how many are in each", () => {
    const style = { ...STYLE, states: { groups: [{ name: "Done", tone: "green" as const }, { name: "Failed", tone: "red" as const }],
      of: (node: GraphNode) => (node.kind === "launch" ? "Done" : null) } };
    const reading = { ...firstReading(style), kinds: [...firstReading(style).kinds, "launch"], here: "file:small.yaml" };
    const all = drawnGraph(GRAPH, style, reading);
    expect(all.states).toEqual([{ name: "Done", colour: TONE_COLOURS.green, count: GRAPH.nodes.filter((node) => node.kind === "launch").length, lit: false }]);
    expect(all.scene.dots.some((dot) => dot.dimmed)).toBe(false);
    const done = drawnGraph(GRAPH, style, { ...reading, states: ["Done"] });
    expect(done.scene.dots.map((dot) => dot.id)).toEqual(all.scene.dots.map((dot) => dot.id));
    // The page the reader is at stays marked.
    expect(done.scene.dots.filter((dot) => !dot.dimmed).map((dot) => dot.id).sort()).toEqual(
      ["file:small.yaml", ...GRAPH.nodes.filter((node) => node.kind === "launch").map((node) => node.id)].sort());
    expect(done.states[0]!.lit).toBe(true);
  });

  test("states hidden go, and what is drawn under one; the dot here and files stay; lit states still dim the rest", () => {
    const graph: Graph = {
      ...GRAPH,
      nodes: [...GRAPH.nodes, { id: "launch:sweep-2", kind: "launch", label: "sweep-2", data: null }, { id: "launch:sweep-1/a", kind: "launch", label: "a", data: null }],
      edges: [...GRAPH.edges, { source: "launch:sweep-2", target: "file:sweep.yaml", relation: "launched_from" },
        { source: "launch:sweep-1/a", target: "launch:sweep-1", relation: "launched_from" }],
    };
    const stateOf: Record<string, string> = { "launch:sweep-1": "Done", "launch:sweep-2": "Failed", "launch:sweep-1/a": "Failed" };
    const style: GraphStyle = { ...WITH_STATES, states: { ...WITH_STATES.states!, of: (node) => stateOf[node.id] ?? null,
      under: (node) => (node.id === "launch:sweep-1/a" ? "launch:sweep-1" : null) } };
    const reading = { ...firstReading(style), rings: [], colouring: "kind" };
    const files = drawnGraph(graph, style, reading).scene.dots.filter((dot) => !(dot.id in stateOf)).map((dot) => dot.id);
    const shown = (hiddenStates: string[], here: string | null = null, states: string[] = []) =>
      drawnGraph(graph, style, { ...reading, hiddenStates, states, here });
    const ids = (drawn: ReturnType<typeof shown>) => drawn.scene.dots.map((dot) => dot.id).sort();

    expect(ids(shown(["Failed"]))).toEqual([...files, "launch:sweep-1"].sort());
    // Done hidden: sweep-1 goes, and takes the one drawn under it, failed as that one is.
    expect(ids(shown(["Done"]))).toEqual([...files, "launch:sweep-2"].sort());
    expect(ids(shown(["Failed"], "launch:sweep-2"))).toContain("launch:sweep-2");
    expect(shown(["Failed"]).states.map((state) => [state.name, state.count])).toEqual([["Done", 1], ["Failed", 2]]);
    expect(shown([], null, ["Done"]).scene.dots.find((dot) => dot.id === "launch:sweep-2")!.dimmed).toBe(true);
    expect(shown([]).scene.dots).toHaveLength(files.length + 3);
  });

  test("the page the reader is at is marked, shown whatever its kind, and named with the dots joined to it; a ring is marked too", () => {
    const { scene } = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), here: "launch:sweep-1", visited: ["file:optimizer.yaml", "launch:sweep-1"] });
    const marks = new Map(scene.dots.map((dot) => [dot.id, dot.mark]));
    expect([marks.get("launch:sweep-1"), marks.get("file:optimizer.yaml"), marks.get("file:small.yaml")]).toEqual(["here", "visited", undefined]);
    expect(scene.dots.filter((dot) => dot.named).map((dot) => dot.id).sort()).toEqual(["file:optimizer.yaml", "file:sweep.yaml", "launch:sweep-1"]);
    const ring = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), here: "vit" }).scene.rings;
    expect(ring.map((each) => [each.id, each.mark])).toEqual([["vit", "here"], ["bert", undefined]]);
  });

  test("rings are round the style's first grouping at first: an outermost group always, its colour kept across scenes", () => {
    const { scene } = drawnGraph(GRAPH, STYLE, firstReading(STYLE));
    expect(scene.rings).toEqual([{ id: "vit", name: "vit", colour: ringColour(0), parent: null },
      { id: "bert", name: "bert", colour: ringColour(0), parent: null }]);
    const dots = new Map(scene.dots.map((dot) => [dot.id, dot.rings]));
    expect(dots.get("file:small.yaml")).toEqual(["vit"]);
    expect(dots.get("file:optimizer.yaml")).toEqual([]);
    const bertAlone = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), hiddenGroups: ["vit"] }).scene.rings;
    expect(bertAlone).toEqual([{ id: "bert", name: "bert", colour: ringColour(0), parent: null }]);
    expect(drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), rings: [] }).scene.rings).toEqual([]);
  });

  test("groups holding the same dots are one ring, and a ring inside another holds two dots or more", () => {
    const folders = (reading: Partial<ReturnType<typeof firstReading>>) => {
      const { scene } = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), rings: ["campaign", "folder"], ...reading });
      return { rings: scene.rings.map((ring) => [ring.id, ring.name, ring.parent]), of: new Map(scene.dots.map((dot) => [dot.id, dot.rings])) };
    };
    // vit holds sweep, small, large and gone; tuning small, large and gone; tuning/deep small and large.
    const all = folders({});
    expect(all.rings).toEqual([["vit", "vit", null], ["tuning", "tuning", "vit"], ["tuning/deep", "deep", "tuning"], ["bert", "bert", null]]);
    expect(all.of.get("file:gone.yaml")).toEqual(["vit", "tuning"]);
    // Without gone, tuning and tuning/deep hold the same two sessions: one ring.
    const joined = folders({ kinds: ["mission", "session", "fragment"] });
    expect(joined.rings).toEqual([["vit", "vit", null], ["tuning/deep", "tuning/deep", "vit"], ["bert", "bert", null]]);
    expect(joined.of.get("file:small.yaml")).toEqual(["vit", "tuning/deep"]);
    // Around small, its folders hold small alone: no ring inside vit.
    const alone = folders({ around: { ids: ["file:small.yaml"], depth: 1 } });
    expect(alone.rings).toEqual([["vit", "vit", null]]);
    expect(alone.of.get("file:small.yaml")).toEqual(["vit"]);
  });

  test("each kind of ring switched on adds its rings, in the style's order; with an outer kind off the inner ones take its place", () => {
    // Folders without their campaign: a kind of ring of their own.
    const byKind: GraphStyle = { ...STYLE, groupings: { campaign: STYLE.groupings!.campaign!,
      folder: (each) => STYLE.groupings!.folder!(each).slice(campaignStep(each.id).length) } };
    const rings = (on: string[]) => drawnGraph(GRAPH, byKind, { ...firstReading(byKind), rings: on }).scene.rings
      .map((ring) => [ring.id, ring.parent]);
    expect(rings(["campaign"])).toEqual([["vit", null], ["bert", null]]);
    expect(rings(["campaign", "folder"])).toEqual([["vit", null], ["tuning", "vit"], ["tuning/deep", "tuning"], ["bert", null]]);
    expect(rings(["folder", "campaign"])).toEqual(rings(["campaign", "folder"]));
    expect(rings(["folder"])).toEqual([["tuning", null], ["tuning/deep", "tuning"]]);
    expect(rings([])).toEqual([]);
  });

  test("a ring is in its kind's colour, the same in every group: the style's own, else the rings' colours in the kinds' order", () => {
    const byKind: GraphStyle = { ...STYLE, groupings: { campaign: STYLE.groupings!.campaign!,
      folder: (each) => STYLE.groupings!.folder!(each).slice(campaignStep(each.id).length) } };
    const colours = (style: GraphStyle) => Object.fromEntries(drawnGraph(GRAPH, style, { ...firstReading(style), rings: ["campaign", "folder"] })
      .scene.rings.map((ring) => [ring.id, ring.colour]));
    expect(colours(byKind)).toEqual({ vit: ringColour(0), bert: ringColour(0), tuning: ringColour(1), "tuning/deep": ringColour(1) });
    const own: GraphStyle = { ...byKind, ringColours: { folder: "#ff6b5b" } };
    expect(colours(own)).toEqual({ vit: ringColour(0), bert: ringColour(0), tuning: "#ff6b5b", "tuning/deep": "#ff6b5b" });
    expect(ringKindColours(own)).toEqual(new Map([["campaign", ringColour(0)], ["folder", "#ff6b5b"]]));
    // A folder holding all its campaign's dots is one ring with it, in the inner kind's colour.
    const whole: GraphStyle = { ...byKind, groupings: { campaign: STYLE.groupings!.campaign!,
      folder: (each) => campaignStep(each.id).map((step) => ({ key: `${step.key}-all`, name: "all" })) } };
    expect(drawnGraph(GRAPH, whole, { ...firstReading(whole), rings: ["campaign", "folder"] }).scene.rings
      .map((ring) => [ring.id, ring.name, ring.colour])).toEqual([["vit-all", "vit/all", ringColour(1)], ["bert-all", "bert/all", ringColour(1)]]);
  });

  test("a ring is drawn round as many dots as its group asks or more, also when it is one ring with the group outside it", () => {
    const asking = (least: number): GraphStyle => ({ ...STYLE, groupings: {
      campaign: STYLE.groupings!.campaign!,
      folder: (each) => STYLE.groupings!.folder!(each).slice(campaignStep(each.id).length).map((step) => ({ ...step, least })) } });
    const ids = (least: number, kinds?: string[]) => drawnGraph(GRAPH, asking(least),
      { ...firstReading(asking(least)), rings: ["folder"], ...(kinds ? { kinds } : {}) }).scene.rings.map((ring) => ring.id);
    // tuning holds small, large and gone; tuning/deep small and large.
    expect(ids(3)).toEqual(["tuning"]);
    expect(ids(4)).toEqual([]);
    // Without gone, tuning and tuning/deep hold the same two: one ring, drawn when either would be.
    expect(ids(2, ["mission", "session", "fragment"])).toEqual(["tuning/deep"]);
  });

  test("a dot is in its kind's tier only when tiers are on", () => {
    expect(dotsOf().get("file:sweep.yaml")!.tier).toBeNull();
    const tiered = dotsOf({ ...firstReading(STYLE), tiers: true });
    expect([tiered.get("file:sweep.yaml")!.tier, tiered.get("file:small.yaml")!.tier, tiered.get("file:gone.yaml")!.tier]).toEqual([1, 2, null]);
  });

  test("a local graph is the dots up to its depth from those it is around, whatever their kind", () => {
    const one = drawnGraph(GRAPH, STYLE, firstReading(STYLE, { ids: ["launch:sweep-1"], depth: 1 }));
    expect(one.nodes.map((each) => each.id)).toEqual(["file:sweep.yaml", "launch:sweep-1"]);
    const three = drawnGraph(GRAPH, STYLE, firstReading(STYLE, { ids: ["launch:sweep-1"], depth: 3 }));
    expect(three.nodes.map((each) => each.id)).toEqual(["file:sweep.yaml", "file:small.yaml", "file:large.yaml", "file:optimizer.yaml",
      "launch:sweep-1", "file:gone.yaml"]);
  });

  test("lone dots are left out when asked, but not the one selected", () => {
    const shown = (selected: string | null) => drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), lone: false, selected })
      .nodes.map((each) => each.id);
    expect(shown(null)).not.toContain("file:lone.yaml");
    expect(shown("file:lone.yaml")).toContain("file:lone.yaml");
  });
});

function renderGraph(props: Partial<Parameters<typeof NetworkGraph>[0]> = {}, available = true) {
  const fake = fakeGraphRenderer(available);
  render(
    <MantineProvider>
      <GraphRenderersContext.Provider value={fake.load}>
        <NetworkGraph graph={GRAPH} style={STYLE} label="Files" settingsName="files" height={400} {...props} />
      </GraphRenderersContext.Provider>
    </MantineProvider>,
  );
  return fake;
}

const latest = (fake: ReturnType<typeof fakeGraphRenderer>) => fake.drawings.at(-1)!.scenes.at(-1)!;

/** Opens the View panel, where the rings, every name, tiers and lone dots are chosen. */
async function openView() {
  fireEvent.click(screen.getByRole("button", { name: /^View/ }));
  await screen.findByRole("checkbox", { name: "All names" });
}

/** The files' style with launches shown, each launch in a state: sweep-1 done. */
const WITH_STATES: GraphStyle = { ...STYLE, kinds: { ...STYLE.kinds, launch: { ...STYLE.kinds.launch!, shown: true } },
  states: { groups: [{ name: "Done", tone: "green" }, { name: "Failed", tone: "red" }], of: (node) => (node.kind === "launch" ? "Done" : null) } };

describe("NetworkGraph", () => {
  test("a dot selected opens the side panel, and one double-clicked is opened", async () => {
    const onOpen = vi.fn();
    const fake = renderGraph({ onOpen, panel: (selected, actions) => (
      <>
        <button onClick={actions.close}>Panel of {selected.label}</button>
        <button onClick={() => actions.select("file:large.yaml")}>Select large</button>
      </>
    ) });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.map((dot) => dot.id)).toContain("file:sweep.yaml");

    act(() => fake.drawings[0]!.select("file:small.yaml"));
    const panel = await screen.findByLabelText("Selected");
    expect(within(panel).getByText("Panel of small.yaml")).toBeTruthy();
    expect(latest(fake).dots.find((dot) => dot.id === "file:small.yaml")!.lit).toBe(true);
    fireEvent.click(within(panel).getByRole("button", { name: "Select large" }));
    expect(await within(panel).findByText("Panel of large.yaml")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Panel of large.yaml" }));
    expect(screen.queryByLabelText("Selected")).toBeNull();

    act(() => fake.drawings[0]!.open("file:sweep.yaml"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "file:sweep.yaml" }));
  });

  test("the search, a hidden colour group and the view's controls reach the drawing", async () => {
    const fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("Search the graph"), { target: { value: "large" } });
    expect(latest(fake).dots.filter((dot) => !dot.dimmed).map((dot) => dot.id)).toEqual(["file:large.yaml"]);

    fireEvent.click(screen.getByRole("button", { name: "bert" }));
    expect(latest(fake).dots.map((dot) => dot.id)).not.toContain("file:lone.yaml");
    expect(screen.getByRole("button", { name: "bert" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Everything in sight" }));
    expect(fake.drawings[0]!.commands).toEqual(["zoomBy 1.4", "reset"]);
  });

  test("the rings, every name and the tiers are chosen", async () => {
    const fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).rings.map((ring) => ring.id)).toEqual(["vit", "bert"]);
    await openView();
    fireEvent.click(screen.getByRole("switch", { name: "folder" }));
    expect(latest(fake).rings.map((ring) => ring.id)).toContain("tuning/deep");
    for (const kind of ["campaign", "folder"]) fireEvent.click(screen.getByRole("switch", { name: kind }));
    expect(latest(fake).rings).toEqual([]);

    expect(latest(fake).dots.some((dot) => dot.named)).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "All names" }));
    expect(latest(fake).dots.every((dot) => dot.named)).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Tiers" }));
    expect(latest(fake).dots.find((dot) => dot.id === "file:sweep.yaml")!.tier).toBe(1);
  });

  test("View shows each kind of ring's colour beside its switch: the rings' key", async () => {
    const fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    await openView();
    const swatch = (kind: string) => screen.getByRole("switch", { name: kind }).closest(".mantine-Switch-root")!
      .querySelector("[data-ring-colour]")!.getAttribute("data-ring-colour");
    expect([swatch("campaign"), swatch("folder")]).toEqual([ringColour(0), ringColour(1)]);
  });

  test("a style with no groupings or tiers has no rings or tiers to choose", async () => {
    const { groupings: _, ...plain } = STYLE;
    const fake = renderGraph({ style: { ...plain, kinds: { ...STYLE.kinds, mission: { name: ["mission", "Missions"], shown: true },
      session: { name: ["session", "Sessions"], shown: true }, fragment: { name: ["shared component", "Shared components"], shown: true },
      launch: { name: ["launch", "Launches"], shown: false } } } });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).rings).toEqual([]);
    await openView();
    expect(screen.queryByRole("group", { name: "Rings" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Tiers" })).toBeNull();
  });

  test("the states hidden in View and a folded legend are kept in this browser; the states lit are not", async () => {
    let fake = renderGraph({ style: WITH_STATES });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("button", { name: "Done" }).getAttribute("aria-pressed")).toBe("true");
    cleanup();

    fake = renderGraph({ style: WITH_STATES });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Done" }).getAttribute("aria-pressed")).toBe("false");
    await openView();
    const hide = () => within(screen.getByRole("group", { name: "Hide" })).getByRole("checkbox", { name: /^Done/ }) as HTMLInputElement;
    fireEvent.click(hide());
    expect(latest(fake).dots.map((dot) => dot.id)).not.toContain("launch:sweep-1");
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();               // nothing of it to light
    fireEvent.click(screen.getByRole("button", { name: "Fold the legend" }));
    expect(screen.queryByRole("group", { name: "Colours" })).toBeNull();
    cleanup();

    fake = renderGraph({ style: WITH_STATES });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.map((dot) => dot.id)).not.toContain("launch:sweep-1");
    await openView();
    expect(hide().checked).toBe(true);
    expect(screen.queryByRole("group", { name: "Colours" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unfold the legend" }));
    expect(within(screen.getByRole("region", { name: "Legend" })).getByRole("group", { name: "Colours" })).toBeTruthy();
  });

  test("View's Hide offers each state dots are in with how many; hiding one marks View changed, and Reset to defaults shows it again", async () => {
    const fake = renderGraph({ style: WITH_STATES });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    const launches = latest(fake).dots.filter((dot) => dot.id.startsWith("launch:")).length;
    await openView();
    const hide = within(screen.getByRole("group", { name: "Hide" }));
    expect(hide.getAllByRole("checkbox").map((chip) => (chip as HTMLInputElement).labels?.[0]?.textContent)).toEqual([`Done (${launches})`]);
    fireEvent.click(hide.getByRole("checkbox", { name: /^Done/ }));
    expect(latest(fake).dots.some((dot) => dot.id.startsWith("launch:"))).toBe(false);
    expect(screen.getByRole("button", { name: "View (changed)" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Forces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reset to defaults", hidden: true }));
    await waitFor(() => expect(latest(fake).dots.filter((dot) => dot.id.startsWith("launch:"))).toHaveLength(launches));
    expect(screen.getByRole("button", { name: "View" })).toBeTruthy();
  });

  test("settings kept before states were hidden in View still load: hiding none, the rest as kept", async () => {
    localStorage.setItem(`${GRAPH_SETTINGS_KEY}.files`, JSON.stringify({ stateMode: "hide", allNames: true, legendFolded: true }));
    let fake = renderGraph({ style: WITH_STATES });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.map((dot) => dot.id)).toContain("launch:sweep-1");
    expect(latest(fake).dots.every((dot) => dot.named)).toBe(true);
    expect(screen.queryByRole("group", { name: "Colours" })).toBeNull();
    cleanup();

    // A state the style does not have: as hiding none.
    localStorage.setItem(`${GRAPH_SETTINGS_KEY}.files`, JSON.stringify({ hiddenStates: ["Done", "Gone"] }));
    fake = renderGraph({ style: WITH_STATES });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.map((dot) => dot.id)).toContain("launch:sweep-1");
  });

  test("View's button says when how the graph looks is not as it first was", async () => {
    renderGraph();
    await openView();
    fireEvent.click(screen.getByRole("checkbox", { name: "All names" }));
    expect(screen.getByRole("button", { name: "View (changed)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "All names" }));
    expect(screen.getByRole("button", { name: "View" })).toBeTruthy();
  });

  test("the kinds shown are chosen, launches among them", async () => {
    const fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Shown: 4 of 5 kinds" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Launches (1)" }));
    expect(latest(fake).dots.map((dot) => dot.id)).toContain("launch:sweep-1");
    expect(latest(fake).lines.map((line) => line.says)).toContain("launched from");
  });

  test("the List shows the same dots, a row selected and opened", async () => {
    const onOpen = vi.fn();
    renderGraph({ onOpen, panel: (selected) => <span>Panel of {selected.label}</span> });
    fireEvent.click(screen.getByText("List"));
    const list = await screen.findByRole("table", { name: "Shown" });
    expect(within(list).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0]!.textContent))
      .toEqual(["sweep.yaml", "small.yaml", "large.yaml", "optimizer.yaml", "lone.yaml", "gone.yaml"]);
    fireEvent.click(within(list).getByText("lone.yaml"));
    expect(await screen.findByText("Panel of lone.yaml")).toBeTruthy();
    fireEvent.click(within(within(list).getByText("lone.yaml").closest("tr")!).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "file:lone.yaml" }));
  });

  test("a local graph reaches as far as the reader chooses", async () => {
    const fake = renderGraph({ around: ["launch:sweep-1"] });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.map((dot) => dot.id)).toEqual(["file:sweep.yaml", "launch:sweep-1"]);
    fireEvent.click(screen.getByText("2 steps"));
    expect(latest(fake).dots.map((dot) => dot.id)).toEqual(["file:sweep.yaml", "file:small.yaml", "file:large.yaml", "launch:sweep-1"]);
  });

  test("every choice is kept in this browser under the graph's settings name; the search and the selection are not", async () => {
    let fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    await openView();
    fireEvent.click(screen.getByRole("checkbox", { name: "All names" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Tiers" }));
    fireEvent.click(screen.getByRole("switch", { name: "campaign" }));
    fireEvent.click(screen.getByRole("button", { name: "Shown: 4 of 5 kinds" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Launches (1)" }));
    fireEvent.change(screen.getByLabelText("Search the graph"), { target: { value: "large" } });
    act(() => fake.drawings[0]!.select("file:small.yaml"));
    cleanup();

    fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    const kept = latest(fake);
    expect(kept.dots.every((dot) => dot.named)).toBe(true);
    expect(kept.dots.find((dot) => dot.id === "file:sweep.yaml")!.tier).toBe(1);
    expect(kept.rings).toEqual([]);
    expect(kept.dots.map((dot) => dot.id)).toContain("launch:sweep-1");
    expect(kept.dots.some((dot) => dot.dimmed || dot.lit)).toBe(false);
    expect((screen.getByLabelText("Search the graph") as HTMLInputElement).value).toBe("");
    cleanup();

    fake = renderGraph({ settingsName: "another" });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.some((dot) => dot.named)).toBe(false);
    expect(latest(fake).rings.map((ring) => ring.id)).toEqual(["vit", "bert"]);
  });

  test("Reset to defaults puts every kept choice back", async () => {
    let fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    await openView();
    fireEvent.click(screen.getByRole("checkbox", { name: "All names" }));
    fireEvent.click(screen.getByRole("switch", { name: "campaign" }));
    fireEvent.click(screen.getByRole("button", { name: "Forces" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reset to defaults", hidden: true }));
    expect(latest(fake).dots.some((dot) => dot.named)).toBe(false);
    expect(latest(fake).rings.map((ring) => ring.id)).toEqual(["vit", "bert"]);
    cleanup();

    fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.some((dot) => dot.named)).toBe(false);
  });

  test("kept settings are checked when read: a value not offered reads as its default, a kind not kept as its style says", async () => {
    localStorage.setItem(`${GRAPH_SETTINGS_KEY}.files`, JSON.stringify({
      kinds: { launch: true, mission: false, gone: true }, colouring: "no such colouring", grouping: "folder", lone: "yes", allNames: true,
      forces: { repel: 9999, lineLength: 50 }, depth: 7,
    }));
    let fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    const read = latest(fake);
    const ids = read.dots.map((dot) => dot.id);
    expect(ids).toContain("launch:sweep-1");
    expect(ids).not.toContain("file:sweep.yaml");
    expect(ids).toEqual(expect.arrayContaining(["file:optimizer.yaml", "file:lone.yaml"]));
    expect(read.rings.map((ring) => ring.id)).toContain("tuning/deep");
    expect(read.dots.every((dot) => dot.named)).toBe(true);
    expect(read.forces).toEqual({ ...DEFAULT_FORCES, lineLength: 50 });
    expect((screen.getByRole("combobox", { name: "Colour by" }) as HTMLInputElement).value).toBe("Colour by campaign");
    cleanup();

    localStorage.setItem(`${GRAPH_SETTINGS_KEY}.files`, "{ not json");
    fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).rings.map((ring) => ring.id)).toEqual(["vit", "bert"]);
    expect(latest(fake).forces).toEqual(DEFAULT_FORCES);
  });

  test("rings kept before there were kinds of ring carry over: one way of ringing as it and the kinds outside it, none as none", async () => {
    const kept = async (settings: object) => {
      cleanup();
      localStorage.setItem(`${GRAPH_SETTINGS_KEY}.files`, JSON.stringify(settings));
      const fake = renderGraph();
      await waitFor(() => expect(fake.drawings).toHaveLength(1));
      await openView();
      return ["campaign", "folder"].filter((kind) => (screen.getByRole("switch", { name: kind }) as HTMLInputElement).checked);
    };
    expect(await kept({ grouping: null })).toEqual([]);
    expect(await kept({ grouping: "folder" })).toEqual(["campaign", "folder"]);
    expect(await kept({ grouping: "campaign" })).toEqual(["campaign"]);
    expect(await kept({ rings: ["folder"] })).toEqual(["folder"]);
    // A kind the style does not have: as at first.
    expect(await kept({ rings: ["folder", "no such kind"] })).toEqual(["campaign"]);
  });

  test("how far a local graph reaches is kept too", async () => {
    let fake = renderGraph({ around: ["launch:sweep-1"] });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    fireEvent.click(screen.getByText("2 steps"));
    cleanup();
    fake = renderGraph({ around: ["launch:sweep-1"] });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.map((dot) => dot.id)).toEqual(["file:sweep.yaml", "file:small.yaml", "file:large.yaml", "launch:sweep-1"]);
  });

  test("a graph its style does not cover says why where it would be drawn", async () => {
    renderGraph({ graph: { ...GRAPH, kinds: [...GRAPH.kinds, "campaign"] } });
    expect((await screen.findByRole("alert")).textContent).toContain("the graph's style has no kind campaign");
  });

  test("a browser that cannot draw says so, and the List still shows the graph", async () => {
    renderGraph({}, false);
    expect(await screen.findByText(/This browser cannot draw the graph/)).toBeTruthy();
    fireEvent.click(screen.getByText("List"));
    expect(await screen.findByRole("table", { name: "Shown" })).toBeTruthy();
  });
});

test("only the graph renderer's adapter knows its drawing library, and pages use the module through its entry", () => {
  const sources = import.meta.glob("../../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const imports = (text: string) => [...text.matchAll(/from\s+"([^"]+)"/g)].map((found) => found[1] as string);
  const library = (name: string) => /^(echarts|echarts-gl|three|plotly|d3|d3-[a-z]+|cytoscape|sigma)(\/|$)/.test(name);
  const outside = Object.entries(sources).filter(([path]) => !path.startsWith("./") && !path.startsWith("../graphs/"));
  expect(outside.length).toBeGreaterThan(100);
  expect(outside.flatMap(([path, text]) => imports(text).filter((name) => /(^|\/)graphs\/./.test(name)).map((name) => `${path} imports ${name}`)))
    .toEqual([]);
  const libraries = Object.entries(sources).filter(([path]) => path.startsWith("./"))
    .flatMap(([path, text]) => [...new Set(imports(text).filter(library).map((name) => name.split("/")[0]))].map((name) => `${path} imports ${name}`));
  expect(libraries).toEqual(["d3-drag", "d3-force", "d3-hierarchy", "d3-selection", "d3-zoom"].map((name) => `./renderers/d3Force.ts imports ${name}`));
});

describe("the Disk layout", () => {
  /** Draws the files' graph with a renderer for each layout, saying which layouts were asked for. */
  function renderLaidOut() {
    const fake = fakeGraphRenderer();
    const asked: string[] = [];
    const load = (layout: string) => { asked.push(layout); return fake.load(); };
    render(
      <MantineProvider>
        <GraphRenderersContext.Provider value={load}>
          <NetworkGraph graph={GRAPH} style={STYLE} label="Files" settingsName="files" height={400} />
        </GraphRenderersContext.Provider>
      </MantineProvider>,
    );
    return { fake, asked };
  }

  test("its bands are the tiers: in the disk a dot is in its kind's tier, tiers on or off", () => {
    const dots = new Map(drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), tiers: false, layout: "disk" }).scene.dots.map((dot) => [dot.id, dot]));
    expect([dots.get("file:sweep.yaml")!.tier, dots.get("file:small.yaml")!.tier]).toEqual([1, 2]);
  });

  test("a graph with tiers is drawn on the plane at first; chosen in View, in the disk, and that is kept", async () => {
    const { fake, asked } = renderLaidOut();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(asked).toEqual(["plane"]);
    await openView();
    fireEvent.click(screen.getByRole("radio", { name: "Disk" }));
    await waitFor(() => expect(asked).toContain("disk"));
    expect(JSON.parse(localStorage.getItem(`${GRAPH_SETTINGS_KEY}.files`)!).layout).toBe("disk");
    // The disk's bands are always the tiers.
    expect(screen.getByRole("checkbox", { name: "Tiers" })).toHaveProperty("disabled", true);
  });

  test("a layout kept that is not one is read as the plane", async () => {
    localStorage.setItem(`${GRAPH_SETTINGS_KEY}.files`, JSON.stringify({ layout: "sphere" }));
    const { fake, asked } = renderLaidOut();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(asked).toEqual(["plane"]);
  });
});

describe("tiers as circles", () => {
  function renderFiles() {
    const fake = fakeGraphRenderer();
    render(
      <MantineProvider>
        <GraphRenderersContext.Provider value={() => fake.load()}>
          <NetworkGraph graph={GRAPH} style={STYLE} label="Files" settingsName="files" height={400} />
        </GraphRenderersContext.Provider>
      </MantineProvider>,
    );
    return fake;
  }
  const lastScene = (fake: ReturnType<typeof fakeGraphRenderer>) => fake.drawings.at(-1)!.scenes.at(-1)!;

  test("with tiers on in the plane, View lays them on circles round each ring's middle, and that is kept", async () => {
    const fake = renderFiles();
    await waitFor(() => expect(fake.drawings.at(-1)?.scenes.length).toBeGreaterThan(0));
    await openView();
    fireEvent.click(screen.getByRole("checkbox", { name: "Tiers" }));
    await waitFor(() => expect(lastScene(fake).tiersAs).toBe("rows"));
    fireEvent.click(await screen.findByRole("radio", { name: "Circles" }));
    await waitFor(() => expect(lastScene(fake).tiersAs).toBe("circles"));
    expect(JSON.parse(localStorage.getItem(`${GRAPH_SETTINGS_KEY}.files`)!).tiersAs).toBe("circles");
    fireEvent.click(screen.getByRole("radio", { name: "Rows" }));
    await waitFor(() => expect(lastScene(fake).tiersAs).toBe("rows"));
  });

  test("rows or circles is offered only with tiers on, in the plane", async () => {
    renderFiles();
    await openView();
    expect(screen.queryByRole("radio", { name: "Circles" }), "tiers off").toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Tiers" }));
    expect(await screen.findByRole("radio", { name: "Circles" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Disk" }));
    await waitFor(() => expect(screen.queryByRole("radio", { name: "Circles" }), "in the disk").toBeNull());
  });

  test("a way kept that is not one is read as rows", async () => {
    localStorage.setItem(`${GRAPH_SETTINGS_KEY}.files`, JSON.stringify({ tiers: true, tiersAs: "spirals" }));
    const fake = renderFiles();
    await waitFor(() => expect(fake.drawings.at(-1)?.scenes.length).toBeGreaterThan(0));
    expect(lastScene(fake).tiersAs).toBe("rows");
  });
});
