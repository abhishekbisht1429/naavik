/** Home's rings: a mission's ring in its mission's colour (training teal, analysis blue, mixed sea-green), one whose
 * file is gone in the colour its launches' type gives, a launch's in its launch's; campaigns a pearl frame, folders
 * orchid; every colour told apart. */

import { expect, test } from "vitest";

import { drawnGraph, firstReading, type Graph, type GraphNode } from "../../ui/graphs";
import { homeGraphStyle } from "./homeGraphStyle";

function mission(path: string, runs: string[]): GraphNode {
  return { id: `file:${path}`, kind: "mission", label: path, data: {
    type: "file", path, kind: "mission", problem: null, session_type: null, modified: null, runs_session_types: runs,
    declared_name: null, campaign: "vit", shared: false, subfolder: "" } } as GraphNode;
}
function launch(id: string, file: string | null, now: string | null, sources: string[] = []): GraphNode {
  return { id: `launch:${id}`, kind: "launch", label: id, data: {
    type: "launch", mission: id, created: "2026-12-07T05:57:00Z", host: null, launched_with_host: null, batch_dir: null,
    description: null, experiment_count: 1, status: "submitted", error: null, origin: "local", submitted_from: null, now: null,
    state: "completed", active: false, experiment_states: null, problem: null, launch_notice: null, attempts: [], campaign: "vit",
    source_missions: sources, observed_at: null, state_is_final: true, launched_file: file, file_now: now, mission_file_version: null, number: null, version_number: null,
    one_session_file: null, kind: null, session_values: null, trained_from: [] } } as GraphNode;
}

const TRAIN = "campaigns/vit/missions/train.yaml";
const PROBE = "campaigns/vit/missions/probe.yaml";
const MIXED = "campaigns/vit/missions/both.yaml";
const GONE = "campaigns/vit/missions/gone.yaml";
const T1 = "train-20261207T055700Z-0123456789ab";
const P1 = "probe-20261208T055700Z-0123456789ab";
const G1 = "gone-20261209T055700Z-0123456789ab";
const G2 = "gone-20261210T055700Z-0123456789ab";
const GRAPH: Graph = {
  kinds: ["mission", "launch"], relations: [], problems: [],
  nodes: [mission(TRAIN, ["training"]), mission(PROBE, ["analysis"]), mission(MIXED, ["training", "analysis"]),
    launch(T1, TRAIN, TRAIN), launch(`${T1.slice(0, -1)}c`, TRAIN, TRAIN), launch(P1, PROBE, PROBE, [T1]), launch(`${P1.slice(0, -1)}c`, PROBE, PROBE, [T1]),
    launch(G1, GONE, null, [T1]), launch(G2, GONE, null, [T1])],
  edges: [],
};

function drawn() {
  const style = homeGraphStyle(GRAPH);
  const scene = drawnGraph(GRAPH, style, { ...firstReading(style), rings: ["campaign", "mission", "launch"],
    kinds: ["mission", "launch"] }).scene;
  const dot = new Map(scene.dots.map((each) => [each.id, each.colour]));
  const ring = (id: string) => scene.rings.find((each) => each.id.endsWith(id) || each.name === id)?.colour;
  return { scene, dot, ring, style };
}

test("a mission's ring is in its mission's colour: training teal, analysis blue", () => {
  const { scene, dot } = drawn();
  const ringOf = (path: string) => scene.rings.find((each) => each.name === path.replace(/^.*\//, "").replace(/\.yaml$/, ""))!.colour;
  expect(dot.get(`file:${TRAIN}`)).toBe("#2fd6b5");
  expect(ringOf(TRAIN)).toBe(dot.get(`file:${TRAIN}`));
  expect(dot.get(`file:${PROBE}`)).toBe("#3399ff");
  expect(ringOf(PROBE)).toBe(dot.get(`file:${PROBE}`));
});

test("the ring of a mission whose file is gone is in the colour its launches' type gives", () => {
  const { scene } = drawn();
  expect(scene.rings.find((each) => each.name === "gone")!.colour).toBe("#3399ff");
});

test("a launch's ring is in its launch's colour, an analysis launch's in its own", () => {
  const style = homeGraphStyle(GRAPH);
  const steps = (id: string) => style.groupings!.launch!(GRAPH.nodes.find((each) => each.id === `launch:${id}`)!);
  const colours = drawnGraph(GRAPH, style, { ...firstReading(style), kinds: ["mission", "launch"] }).scene.dots;
  const dotOf = (id: string) => colours.find((each) => each.id === `launch:${id}`)!.colour;
  expect(steps(T1)[0]!.colour).toBe(dotOf(T1));
  expect(steps(P1)[0]!.colour).toBe(dotOf(P1));
  expect(dotOf(T1)).not.toBe(dotOf(P1));
});

test("campaign rings are a pale frame, folders orchid, and View's key shows the colours mission and launch rings take", () => {
  const { style } = drawn();
  expect(style.ringColours!.campaign).toBe("#e8e8f0");
  expect(style.ringColours!.folder).toBe("#cd74b9");
  expect(style.ringSwatches!.mission).toEqual(["#2fd6b5", "#3399ff", "#1c8f6e"]);
  expect(new Set([...Object.values(style.ringColours!), ...style.ringSwatches!.mission!, ...style.ringSwatches!.launch!]).size)
    .toBe(7);
});
