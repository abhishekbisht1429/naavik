/** A node the style says is at work (a launch running) is a busy dot in the scene, which the renderer turns an arc
 * round; no other is. */

import { expect, test } from "vitest";

import { drawnGraph, firstReading, type Graph, type GraphNode, type GraphStyle } from ".";

const node = (id: string): GraphNode => ({ id, kind: "piece", label: id, data: null });
const GRAPH: Graph = { kinds: ["piece"], relations: [], problems: [], nodes: ["a", "b", "c"].map(node), edges: [] } as Graph;
const STYLE: GraphStyle = {
  kinds: { piece: { name: ["piece", "pieces"], shown: true } }, relations: {},
  colourings: { kind: (each) => each.kind }, name: (each) => each.id, says: () => [], wrong: () => false,
};
const busy = (style: GraphStyle) =>
  drawnGraph(GRAPH, style, firstReading(style)).scene.dots.filter((dot) => dot.busy === true).map((dot) => dot.id);

test("the dots the style says are at work are busy, and no other", () => {
  expect(busy({ ...STYLE, busy: (each) => each.id !== "b" })).toEqual(["a", "c"]);
  expect(busy(STYLE)).toEqual([]);
});
