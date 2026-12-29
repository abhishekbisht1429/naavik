/** A ring is in its kind's colour, or in its own when its group gives one (the dot it is about's, say); View's key
 * shows every colour a kind's rings take. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { drawnGraph, fakeGraphRenderer, firstReading, type Graph, type GraphNode, GraphRenderersContext, type GraphStyle,
  NetworkGraph } from ".";

afterEach(cleanup);

const node = (id: string, kind: string): GraphNode => ({ id, kind, label: id, data: null });
const GRAPH: Graph = { kinds: ["mission", "launch"], relations: [], problems: [],
  nodes: [node("a", "mission"), node("a-1", "launch"), node("a-2", "launch"), node("b", "mission"), node("b-1", "launch")], edges: [] };
const own = (id: string) => (id.startsWith("a") ? "#2fd6b5" : undefined);
const STYLE: GraphStyle = {
  kinds: { mission: { name: ["mission", "missions"], shown: true }, launch: { name: ["launch", "launches"], shown: true } },
  relations: {}, colourings: { kind: (each) => each.kind }, name: (each) => each.id, says: () => [], wrong: () => false,
  groupings: {
    campaign: () => [{ key: "vit", name: "vit" }],
    mission: (each) => { const colour = own(each.id); return [{ key: each.id[0]!, name: each.id[0]!, ...(colour ? { colour } : {}) }]; },
  },
  ringColours: { campaign: "#e8e8f0", mission: "#888888" },
  ringSwatches: { mission: ["#2fd6b5", "#3399ff"] },
};

test("a ring is in the colour its group gives, else in its kind's", () => {
  const rings = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), rings: ["campaign", "mission"] }).scene.rings;
  expect(Object.fromEntries(rings.map((ring) => [ring.id, ring.colour]))).toEqual({ vit: "#e8e8f0", a: "#2fd6b5", b: "#888888" });
});

test("a ring that is one with the group outside it keeps the inner group's own colour", () => {
  const alone: Graph = { ...GRAPH, nodes: GRAPH.nodes.filter((each) => each.id.startsWith("a")) };
  const rings = drawnGraph(alone, STYLE, { ...firstReading(STYLE), rings: ["campaign", "mission"] }).scene.rings;
  expect(rings.map((ring) => [ring.id, ring.colour])).toEqual([["a", "#2fd6b5"]]);
});

test("View's key shows every colour a kind's rings take, else its kind's one", async () => {
  const fake = fakeGraphRenderer();
  render(<MantineProvider><GraphRenderersContext.Provider value={fake.load}>
    <NetworkGraph graph={GRAPH} style={STYLE} label="Missions" settingsName="ring-colours" height={300} />
  </GraphRenderersContext.Provider></MantineProvider>);
  fireEvent.click(screen.getByRole("button", { name: /^View/ }));
  const swatches = async (name: string) => [...(await screen.findByRole("switch", { name })).closest(".mantine-Switch-root")!
    .querySelectorAll("[data-ring-colour]")].map((each) => each.getAttribute("data-ring-colour"));
  expect(await swatches("mission")).toEqual(["#2fd6b5", "#3399ff"]);
  expect(await swatches("campaign")).toEqual(["#e8e8f0"]);
});
