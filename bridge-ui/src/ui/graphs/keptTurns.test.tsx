/** With tiers, a dot or a ring the reader drops elsewhere round its circle is kept there: the drawing tells it, the
 * graph keeps it with its settings (so it is there again in a new drawing, after a reload), and Reset to defaults lays
 * the graph out afresh. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { drawnGraph, fakeGraphRenderer, firstReading, type Graph, GRAPH_SETTINGS_KEY, type GraphNode, GraphRenderersContext,
  type GraphStyle, NetworkGraph } from ".";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const node = (id: string): GraphNode => ({ id, kind: "piece", label: id, data: null });
const GRAPH: Graph = { kinds: ["piece"], relations: ["uses"], problems: [], nodes: ["a", "b", "c"].map(node),
  edges: [{ source: "b", target: "a", relation: "uses" }, { source: "c", target: "a", relation: "uses" }] } as Graph;
const STYLE: GraphStyle = {
  kinds: { piece: { name: ["piece", "pieces"], shown: true, tier: 1 } }, relations: { uses: { says: "uses" } },
  colourings: { kind: (each) => each.kind }, name: (each) => each.id, says: () => [], wrong: () => false, tiersAtFirst: true,
};
const KEPT = { dots: { b: -0.5 }, rings: { "ring:x": 1.2 } };

test("what was kept goes into the scene with tiers, and only then", () => {
  const reading = { ...firstReading(STYLE), kept: KEPT };
  expect(drawnGraph(GRAPH, STYLE, reading).scene.kept).toEqual(KEPT);
  expect(drawnGraph(GRAPH, STYLE, { ...reading, tiers: false }).scene.kept).toBeUndefined();
  expect(drawnGraph(GRAPH, STYLE, firstReading(STYLE)).scene.kept).toBeUndefined();
});

function renderGraph() {
  const fake = fakeGraphRenderer();
  render(
    <MantineProvider>
      <GraphRenderersContext.Provider value={fake.load}>
        <NetworkGraph graph={GRAPH} style={STYLE} label="Pieces" settingsName="kept" height={400} />
      </GraphRenderersContext.Provider>
    </MantineProvider>,
  );
  return fake;
}
const latest = (fake: ReturnType<typeof fakeGraphRenderer>) => fake.drawings.at(-1)!.scenes.at(-1)!;

test("a drop the drawing tells is kept: drawn so at once, again after a reload, and gone with Reset to defaults", async () => {
  let fake = renderGraph();
  await waitFor(() => expect(fake.drawings).toHaveLength(1));
  act(() => { fake.drawings[0]!.keep({ ring: "ring:x" }, 1.2); fake.drawings[0]!.keep({ dot: "b" }, -0.5); });
  await waitFor(() => expect(latest(fake).kept).toEqual(KEPT));

  cleanup();
  fake = renderGraph();
  await waitFor(() => expect(fake.drawings).toHaveLength(1));
  expect(fake.drawings[0]!.scenes[0]!.kept).toEqual(KEPT);

  fireEvent.click(screen.getByRole("button", { name: "Forces" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reset to defaults", hidden: true }));
  await waitFor(() => expect(latest(fake).kept).toBeUndefined());
});

test("what is kept is read as turns only: anything else kept there is left out", async () => {
  localStorage.setItem(`${GRAPH_SETTINGS_KEY}.kept`, JSON.stringify({ kept: { dots: { a: "north", b: -0.5, c: null }, rings: 5 } }));
  const fake = renderGraph();
  await waitFor(() => expect(fake.drawings).toHaveLength(1));
  expect(latest(fake).kept).toEqual({ dots: { b: -0.5 }, rings: {} });
});
