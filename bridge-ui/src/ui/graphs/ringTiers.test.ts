/** With tiers, a ring stands for the tier its group says (a mission's ring, the missions', also with its mission's dot
 * not in it); without tiers, none does. */

import { expect, test } from "vitest";

import { homeGraphStyle } from "../../features/home/homeGraphStyle";
import { drawnGraph, firstReading, type Graph, type GraphNode, type GraphStyle } from ".";

const node = (id: string, kind: string): GraphNode => ({ id, kind, label: id, data: null });
const GRAPH: Graph = { kinds: ["mission", "launch"], relations: [], problems: [],
  nodes: [node("a", "mission"), node("a-1", "launch"), node("b-1", "launch"), node("b-2", "launch")], edges: [] };
const STYLE: GraphStyle = {
  kinds: { mission: { name: ["mission", "missions"], shown: true, tier: 3 }, launch: { name: ["launch", "launches"], shown: true, tier: 4 } },
  relations: {}, colourings: { kind: (each) => each.kind }, name: (each) => each.id, says: () => [], wrong: () => false,
  groupings: { mission: (each) => [{ key: each.id[0]!, name: each.id[0]!, tier: 3 }] },
};

test("with tiers, a ring stands for its group's tier, also when the dot it is about is not in it; without, none does", () => {
  const tiers = (on: boolean) => Object.fromEntries(drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), tiers: on, rings: ["mission"] })
    .scene.rings.map((ring) => [ring.id, ring.tier]));
  expect(tiers(true)).toEqual({ a: 3, b: 3 });
  expect(tiers(false)).toEqual({ a: undefined, b: undefined });
});

test("Home's mission rings stand for the missions' tier, its launch rings for the launches'", () => {
  const style = homeGraphStyle({ kinds: [], relations: [], problems: [], nodes: [], edges: [] });
  const launch: GraphNode = { id: "launch:x-20261207T055700Z-0123456789ab", kind: "launch", label: "x-20261207T055700Z-0123456789ab",
    data: { type: "launch", mission: "x-20261207T055700Z-0123456789ab", created: null, host: null, launched_with_host: null, batch_dir: null,
      description: null, experiment_count: 1, status: "submitted", error: null, origin: "local", submitted_from: null, now: null, state: null,
      active: null, experiment_states: null, problem: null, launch_notice: null, attempts: [], campaign: "vit", source_missions: [],
      observed_at: null, state_is_final: false, launched_file: "campaigns/vit/missions/x.yaml", file_now: null, mission_file_version: null, number: null, version_number: null,
      one_session_file: null, kind: null, session_values: null, trained_from: [] } } as GraphNode;
  const own = homeGraphStyle({ kinds: ["launch"], relations: [], problems: [], nodes: [launch], edges: [] });
  expect(own.groupings!.mission!(launch).map((step) => step.tier)).toEqual([style.kinds.mission!.tier]);
  expect(own.groupings!.launch!(launch).map((step) => step.tier)).toEqual([style.kinds.launch!.tier]);
});
