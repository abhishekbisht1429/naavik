/** A spotlight (what the page picked: lit tags' selections) lights its dots and dims the rest, with their lines, as the
 * search does, never the dot here or the one selected; each dot in it carries the colours of the glow round it, and
 * while there is one no dot glows in its own colour (each carries a glow, none: empty). */

import { expect, test } from "vitest";

import { drawnGraph, firstReading, type Graph, type GraphNode, type GraphReading, type GraphStyle } from ".";

const node = (id: string): GraphNode => ({ id, kind: "piece", label: id, data: null });
const GRAPH = {
  kinds: ["piece"], relations: ["joins"], problems: [], nodes: ["a", "b", "c", "d"].map(node),
  edges: [{ source: "a", target: "b", relation: "joins" }, { source: "c", target: "d", relation: "joins" }],
} as Graph;
const STYLE: GraphStyle = {
  kinds: { piece: { name: ["piece", "pieces"], shown: true } }, relations: { joins: { says: "joins" } },
  colourings: { kind: (each) => each.kind }, name: (each) => each.id, says: () => [], wrong: () => false,
};
const LIME = "#8cf834", SKY = "#50d0f2";

const drawn = (reading: Partial<GraphReading>) => drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), ...reading }).scene;

test("a spotlight lights its dots and dims the rest and their lines; the dot here and the one selected stay lit", () => {
  const lit = (reading: Partial<GraphReading>) => {
    const scene = drawn(reading);
    return { dots: scene.dots.filter((dot) => !dot.dimmed).map((dot) => dot.id), lines: scene.lines.filter((line) => !line.dimmed).length };
  };
  expect(lit({})).toEqual({ dots: ["a", "b", "c", "d"], lines: 2 });
  expect(lit({ spotlight: new Map([["a", [LIME]], ["b", []]]) })).toEqual({ dots: ["a", "b"], lines: 1 });
  expect(lit({ spotlight: new Map() })).toEqual({ dots: [], lines: 0 });
  expect(lit({ spotlight: new Map([["a", [LIME]]]), here: "c", selected: "d" })).toEqual({ dots: ["a", "c", "d"], lines: 1 });
});

test("a dot in the spotlight carries its glow's colours in their order; every other dot an empty glow; none without one", () => {
  const glows = (reading: Partial<GraphReading>) => Object.fromEntries(drawn(reading).dots.map((dot) => [dot.id, dot.glow]));
  expect(glows({})).toEqual({ a: undefined, b: undefined, c: undefined, d: undefined });
  expect(glows({ spotlight: new Map([["a", [LIME, SKY]], ["b", [SKY]], ["c", []]]) }))
    .toEqual({ a: [LIME, SKY], b: [SKY], c: [], d: [] });
});
