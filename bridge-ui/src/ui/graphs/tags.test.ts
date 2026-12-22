/** A node the style gives tags is a dot carrying their colours, in their order (the renderer draws a hexagon round
 * it); a spotlight (what the page picked: a tag's selection) lights its dots and dims the rest, with their lines, as
 * the search does, never the dot here or the one selected. */

import { expect, test } from "vitest";

import { drawnGraph, firstReading, type Graph, type GraphNode, type GraphStyle } from ".";

const node = (id: string): GraphNode => ({ id, kind: "piece", label: id, data: null });
const GRAPH = {
  kinds: ["piece"], relations: ["joins"], problems: [], nodes: ["a", "b", "c", "d"].map(node),
  edges: [{ source: "a", target: "b", relation: "joins" }, { source: "c", target: "d", relation: "joins" }],
} as Graph;
const STYLE: GraphStyle = {
  kinds: { piece: { name: ["piece", "pieces"], shown: true } }, relations: { joins: { says: "joins" } },
  colourings: { kind: (each) => each.kind }, name: (each) => each.id, says: () => [], wrong: () => false,
  tags: (each) => ({ a: ["#f7aafe"], b: ["#f7aafe", "#7df9ff"] } as Record<string, string[]>)[each.id] ?? [],
};

test("a dot carries its tags' colours in their order; one without tags carries none", () => {
  const dots = new Map(drawnGraph(GRAPH, STYLE, firstReading(STYLE)).scene.dots.map((dot) => [dot.id, dot]));
  expect(dots.get("a")!.tags).toEqual(["#f7aafe"]);
  expect(dots.get("b")!.tags).toEqual(["#f7aafe", "#7df9ff"]);
  expect(dots.get("c")!.tags).toBeUndefined();
  const { tags: _, ...untagged } = STYLE;
  expect(drawnGraph(GRAPH, untagged, firstReading(untagged)).scene.dots.every((dot) => dot.tags === undefined)).toBe(true);
});

test("a spotlight lights its dots and dims the rest and their lines; the dot here and the one selected stay lit", () => {
  const lit = (reading: Partial<ReturnType<typeof firstReading>>) => {
    const { scene } = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), ...reading });
    return { dots: scene.dots.filter((dot) => !dot.dimmed).map((dot) => dot.id), lines: scene.lines.filter((line) => !line.dimmed).length };
  };
  expect(lit({})).toEqual({ dots: ["a", "b", "c", "d"], lines: 2 });
  expect(lit({ spotlight: ["a", "b"] })).toEqual({ dots: ["a", "b"], lines: 1 });
  expect(lit({ spotlight: [] })).toEqual({ dots: [], lines: 0 });
  expect(lit({ spotlight: ["a"], here: "c", selected: "d" })).toEqual({ dots: ["a", "c", "d"], lines: 1 });
});
