/** The dots a page says are picked wear the pick's ring and their names; nothing else of the drawing changes, and a
 * graph given none is drawn as ever. */

import { expect, test } from "vitest";

import { drawnGraph, firstReading, type Graph, type GraphNode, type GraphReading, type GraphStyle } from ".";

const node = (id: string): GraphNode => ({ id, kind: "piece", label: id, data: null });
const GRAPH = {
  kinds: ["piece"], relations: ["joins"], problems: [], nodes: ["a", "b", "c"].map(node),
  edges: [{ source: "a", target: "b", relation: "joins" }],
} as Graph;
const STYLE: GraphStyle = {
  kinds: { piece: { name: ["piece", "pieces"], shown: true } }, relations: { joins: { says: "joins" } },
  colourings: { kind: (each) => each.kind }, name: (each) => each.id, says: () => [], wrong: () => false,
};

const drawn = (reading: Partial<GraphReading>) => drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), ...reading }).scene;

test("a dot the page picked is ringed as picked and named; the others are as they were, none dimmed", () => {
  const scene = drawn({ picked: new Set(["a", "c", "not drawn"]) });
  expect(scene.dots.map((dot) => [dot.id, dot.picked ?? false, dot.named, dot.dimmed, dot.lit])).toEqual([
    ["a", true, true, false, false], ["b", false, false, false, false], ["c", true, true, false, false],
  ]);
});

test("with none picked, or none said, the scene is the one drawn without", () => {
  expect(drawn({ picked: new Set() })).toEqual(drawn({}));
  expect(drawn({}).dots.some((dot) => "picked" in dot)).toBe(false);
});
