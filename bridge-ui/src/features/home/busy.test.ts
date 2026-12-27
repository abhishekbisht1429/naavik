/** Home's dots at work: a launch or an experiment running glows; one waiting, done or failed, and a file, do not. */

import { expect, test } from "vitest";

import { drawnGraph, firstReading, type Graph, type GraphNode } from "../../ui/graphs";
import { homeGraphStyle } from "./homeGraphStyle";

function launch(id: string, state: string): GraphNode {
  return { id: `launch:${id}`, kind: "launch", label: id, data: {
    type: "launch", mission: id, created: "2026-12-07T05:57:00Z", host: null, launched_with_host: null, batch_dir: null,
    description: null, experiment_count: 1, status: "submitted", error: null, origin: "local", submitted_from: null, now: null,
    state, active: state === "running", experiment_states: null, problem: null, launch_notice: null, attempts: [], campaign: "vit",
    source_missions: [], observed_at: null, state_is_final: state !== "running", launched_file: null, file_now: null,
    mission_file_version: null, number: null, version_number: null, one_session_file: null, kind: null, session_values: null, trained_from: [] } } as GraphNode;
}
const experiment = (name: string, state: string): GraphNode => ({ id: `experiment:${name}`, kind: "experiment", label: name,
  data: { type: "experiment", launch: "sweep", campaign: "vit", name, values: "", state } } as GraphNode);
const mission: GraphNode = { id: "file:campaigns/vit/missions/m.yaml", kind: "mission", label: "m", data: {
  type: "file", path: "campaigns/vit/missions/m.yaml", kind: "mission", problem: null, session_type: null, modified: null,
  runs_session_types: [], declared_name: null, campaign: "vit", shared: false, subfolder: "" } } as GraphNode;

test("a launch or an experiment running is busy; one waiting, done or failed, and a file, are not", () => {
  const nodes = [mission, launch("sweep", "running"), launch("queued", "submitted"), launch("over", "completed"),
    experiment("sweep/000", "running"), experiment("sweep/001", "failed"), experiment("sweep/002", "done")];
  const graph: Graph = { kinds: ["mission", "launch", "experiment"], relations: [], problems: [], nodes, edges: [] } as Graph;
  const style = homeGraphStyle(graph);
  const reading = { ...firstReading(style), kinds: ["mission", "launch", "experiment"] };
  const busy = drawnGraph(graph, style, reading).scene.dots.filter((dot) => dot.busy).map((dot) => dot.id);
  expect(busy.sort()).toEqual(["experiment:sweep/000", "launch:sweep"]);
});
