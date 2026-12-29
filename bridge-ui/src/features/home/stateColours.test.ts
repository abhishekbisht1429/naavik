/** Home draws an experiment in its state's colour, inside its launch's ring: so a launch's colour (its dot's, its
 * ring's, its "launched from" line's) is far from every state's colour, and the two kinds of launch from each other. */

import { expect, test } from "vitest";

import { drawnGraph, firstReading, type Graph, type GraphNode, TONE_COLOURS } from "../../ui/graphs";
import { homeGraphStyle } from "./homeGraphStyle";

const launch = (id: string, state: string): GraphNode => ({ id: `launch:${id}`, kind: "launch", label: id, data: {
  type: "launch", mission: id, created: "2026-12-07T05:57:00Z", host: null, launched_with_host: null, batch_dir: null,
  description: null, experiment_count: 2, status: "submitted", error: null, origin: "local", submitted_from: null, now: null,
  state, active: false, experiment_states: null, problem: null, launch_notice: null, attempts: [], campaign: "vit",
  source_missions: [], observed_at: null, state_is_final: true, launched_file: null, file_now: null,
  mission_file_version: null, number: null, version_number: null, one_session_file: null, kind: null, session_values: null, trained_from: [] } } as GraphNode);
const experiment = (name: string, state: string | null): GraphNode => ({ id: `experiment:${name}`, kind: "experiment", label: name,
  data: { type: "experiment", launch: "sweep", campaign: "vit", name, values: "", state } } as GraphNode);
const GRAPH: Graph = { kinds: ["launch", "experiment"], relations: [], problems: [], edges: [],
  nodes: [launch("sweep", "partly_failed"), experiment("sweep/000", "failed"), experiment("sweep/001", "completed"),
    experiment("sweep/002", "pending"), experiment("sweep/003", "cancelled"), experiment("sweep/004", null)] } as Graph;

/** OKLab distance ×100 (as the dataviz validator measures it, to normal sight). */
function apart(x: string, y: string): number {
  const lab = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
      0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt) as [number, number, number];
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  const [a, b] = [lab(x), lab(y)];
  return 100 * Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
}

test("an experiment is its state's colour all over (its kind's before it was observed); a launch keeps its kind's, its state at its middle", () => {
  const style = homeGraphStyle(GRAPH);
  const reading = { ...firstReading(style), kinds: ["launch", "experiment"] };
  const dots = new Map(drawnGraph(GRAPH, style, reading).scene.dots.map((dot) => [dot.id, dot]));
  expect(["000", "001", "002", "003"].map((name) => [dots.get(`experiment:sweep/${name}`)!.colour, dots.get(`experiment:sweep/${name}`)!.centreDot]))
    .toEqual([TONE_COLOURS.red, TONE_COLOURS.green, TONE_COLOURS.yellow, TONE_COLOURS.orange].map((colour) => [colour, null]));
  expect(dots.get("experiment:sweep/004")!.colour).toBe(style.colours!.kind!.Experiments);
  expect([dots.get("launch:sweep")!.colour, dots.get("launch:sweep")!.centreDot]).toEqual([style.colours!.kind!.Launches, [TONE_COLOURS.green, TONE_COLOURS.red]]);
});

test("each kind of launch is far, to normal sight, from every state's colour and from the other kind", () => {
  const colours = homeGraphStyle(GRAPH).colours!.kind!;
  const launches = [colours.Launches!, colours["Analysis launches"]!];
  const near = launches.flatMap((colour) => Object.entries(TONE_COLOURS).map(([tone, state]) => [colour, tone, Math.round(apart(colour, state))] as const))
    .filter(([, , distance]) => distance < 15);
  expect(near).toEqual([]);
  expect(apart(launches[0]!, launches[1]!)).toBeGreaterThanOrEqual(15);
});
