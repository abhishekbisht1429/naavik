/** A colouring may give some dots a tone of their own (an experiment its state's): those dots are in it, the rest of
 * their group in its colour, and the legend shows every colour the group's dots take. */

import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { drawnGraph, fakeGraphRenderer, firstReading, type Graph, type GraphNode, GraphRenderersContext, type GraphStyle,
  NetworkGraph } from ".";
import { TONE_COLOURS } from "./look";

afterEach(cleanup);

const STATES: Record<string, "red" | "green" | null> = { ok: "green", broken: "red", quiet: null, fine: "green" };
const node = (id: string, kind: string): GraphNode => ({ id, kind, label: id, data: null });
const GRAPH: Graph = { kinds: ["job", "file"], relations: [], problems: [],
  nodes: [node("ok", "job"), node("broken", "job"), node("quiet", "job"), node("fine", "job"), node("plan", "file")], edges: [] } as Graph;
const STYLE: GraphStyle = {
  kinds: { job: { name: ["job", "Jobs"], shown: true }, file: { name: ["file", "Files"], shown: true } },
  relations: {},
  colourings: { kind: (each) => each.kind, name: (each) => each.id },
  colours: { kind: { job: "#ffeecc", file: "#a3ff12" } },
  ownTones: { kind: (each) => STATES[each.id] ?? null },
  name: (each) => each.id, says: () => [], wrong: () => false,
};
const colourOf = (graph: ReturnType<typeof drawnGraph>, id: string) => graph.scene.dots.find((dot) => dot.id === id)!.colour;

test("a dot with a tone of its own is in that tone; the rest of its group keep their group's colour", () => {
  const drawn = drawnGraph(GRAPH, STYLE, firstReading(STYLE));
  expect(["ok", "broken", "quiet", "fine", "plan"].map((id) => colourOf(drawn, id)))
    .toEqual([TONE_COLOURS.green, TONE_COLOURS.red, "#ffeecc", TONE_COLOURS.green, "#a3ff12"]);
});

test("another colouring keeps its groups' colours", () => {
  const drawn = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), colouring: "name" });
  expect(colourOf(drawn, "broken")).not.toBe(TONE_COLOURS.red);
  expect(drawn.legend.every((group) => group.colours === undefined)).toBe(true);
});

test("the legend gives a group every colour its dots take, in the tones' order, its own only when a dot has it", () => {
  const { legend } = drawnGraph(GRAPH, STYLE, firstReading(STYLE));
  expect(legend.find((group) => group.name === "job")!.colours).toEqual([TONE_COLOURS.green, TONE_COLOURS.red, "#ffeecc"]);
  expect(legend.find((group) => group.name === "file")!.colours).toBeUndefined();
  const observed: Graph = { ...GRAPH, nodes: GRAPH.nodes.filter((each) => each.id !== "quiet") };
  expect(drawnGraph(observed, STYLE, firstReading(STYLE)).legend.find((group) => group.name === "job")!.colours)
    .toEqual([TONE_COLOURS.green, TONE_COLOURS.red]);
});

test("the legend's swatch for such a group shows its colours", async () => {
  const fake = fakeGraphRenderer();
  render(<MantineProvider><GraphRenderersContext.Provider value={fake.load}>
    <NetworkGraph graph={GRAPH} style={STYLE} label="Jobs" settingsName="own-tones" height={300} />
  </GraphRenderersContext.Provider></MantineProvider>);
  const swatchOf = async (name: string) => (await screen.findAllByRole("button", { name }))[0]!.querySelector("[data-colours]")!.getAttribute("data-colours");
  expect(await swatchOf("job")).toBe([TONE_COLOURS.green, TONE_COLOURS.red, "#ffeecc"].join(" "));
  expect(await swatchOf("file")).toBe("#a3ff12");
});
