/** A relation drawn other than plain says how (a pattern, a colour) on its lines and in the legend's key, so two
 * relations are told apart by more than their words. */

import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { drawnGraph, fakeGraphRenderer, firstReading, type Graph, type GraphNode, GraphRenderersContext, type GraphStyle,
  NetworkGraph } from ".";

afterEach(cleanup);

const node = (id: string): GraphNode => ({ id, kind: "piece", label: id, data: null });
const GRAPH: Graph = { kinds: ["piece"], relations: ["uses", "follows", "copies", "old"], problems: [],
  nodes: ["a", "b", "c", "d", "e"].map(node),
  edges: [{ source: "b", target: "a", relation: "uses" }, { source: "c", target: "a", relation: "follows" },
    { source: "d", target: "b", relation: "follows" }, { source: "e", target: "c", relation: "copies" },
    { source: "e", target: "d", relation: "old" }] } as Graph;
const STYLE: GraphStyle = {
  kinds: { piece: { name: ["piece", "pieces"], shown: true } },
  relations: {
    uses: { says: "uses" },
    follows: { says: "follows", pattern: "dotted", colour: "#3399ff" },
    copies: { says: "copies", pattern: "dashDotted" },
    old: { says: "was once", dashed: true },
  },
  colourings: { kind: (each) => each.kind }, name: (each) => each.id, says: () => [], wrong: () => false,
};

test("a relation's pattern and colour reach its lines; a plain one's lines stay solid in the graph's colour", () => {
  const lines = drawnGraph(GRAPH, STYLE, firstReading(STYLE)).scene.lines;
  const of = (says: string) => lines.filter((line) => line.says === says).map((line) => [line.pattern ?? null, line.colour ?? null, line.dashed]);
  expect(of("uses")).toEqual([[null, null, false]]);
  expect(of("follows")).toEqual([["dotted", "#3399ff", true], ["dotted", "#3399ff", true]]);
  expect(of("copies")).toEqual([["dashDotted", null, true]]);
  expect(of("was once")).toEqual([[null, null, true]]);
});

test("the key names each relation drawn other than plain once, with how it is drawn", () => {
  expect(drawnGraph(GRAPH, STYLE, firstReading(STYLE)).lineKinds).toEqual([
    { says: "follows", pattern: "dotted", colour: "#3399ff" },
    { says: "copies", pattern: "dashDotted", colour: null },
    { says: "was once", pattern: "dashed", colour: null },
  ]);
});

test("the legend shows a line drawn as each such relation is, beside its words", async () => {
  const fake = fakeGraphRenderer();
  render(<MantineProvider><GraphRenderersContext.Provider value={fake.load}>
    <NetworkGraph graph={GRAPH} style={STYLE} label="Pieces" settingsName="line-kinds" height={300} />
  </GraphRenderersContext.Provider></MantineProvider>);
  const key = await screen.findByRole("list", { name: "Lines" });
  const items = within(key).getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual(["follows", "copies", "was once"]);
  const drawn = (says: string) => {
    const sample = within(key).getByRole("listitem", { name: says }).querySelector("[data-line-pattern]")!;
    return [sample.getAttribute("data-line-pattern"), sample.getAttribute("data-line-colour")];
  };
  expect(drawn("follows")).toEqual(["dotted", "#3399ff"]);
  expect(drawn("copies")[0]).toBe("dashDotted");
  expect(drawn("was once")[0]).toBe("dashed");
  expect(within(key).queryByRole("listitem", { name: "uses" })).toBeNull();
});
