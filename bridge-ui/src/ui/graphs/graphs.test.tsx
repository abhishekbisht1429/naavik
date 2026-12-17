import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { figureTheme } from "../figures";
import { fakeGraphRenderer, firstReading, type Graph, GraphRenderersContext, type GraphStyle, NetworkGraph, WRONG } from ".";
import { drawnGraph } from "./model";

afterEach(cleanup);

const THEME = figureTheme("light");

function node(id: string, kind: string, campaign: string | null = null) {
  return { id, kind, label: id.replace(/^\w+:/, ""), data: null, campaign };
}

/** A mission running two sessions, one including a shared file, a launch made from the mission, and a lone session. */
const NODES = [
  node("file:sweep.yaml", "mission", "vit"), node("file:small.yaml", "session", "vit"), node("file:large.yaml", "session", "vit"),
  node("file:optimizer.yaml", "fragment", null), node("file:lone.yaml", "session", "bert"), node("launch:sweep-1", "launch", "vit"),
  node("file:gone.yaml", "missing", "vit"),
];

const GRAPH: Graph = {
  kinds: ["mission", "session", "fragment", "missing", "launch", "project"],
  relations: ["runs", "includes", "launched_from"],
  nodes: NODES.map(({ campaign: _, ...rest }) => rest),
  edges: [
    { source: "file:sweep.yaml", target: "file:small.yaml", relation: "runs" },
    { source: "file:sweep.yaml", target: "file:large.yaml", relation: "runs" },
    { source: "file:small.yaml", target: "file:optimizer.yaml", relation: "includes" },
    { source: "file:large.yaml", target: "file:gone.yaml", relation: "includes" },
    { source: "launch:sweep-1", target: "file:sweep.yaml", relation: "launched_from" },
  ],
  problems: [],
};

const CAMPAIGN = new Map(NODES.map((each) => [each.id, each.campaign ?? "shared"]));

const STYLE: GraphStyle = {
  kinds: {
    mission: { name: ["mission", "Missions"], shape: "diamond", size: 12, shown: true },
    session: { name: ["session", "Sessions"], shape: "circle", size: 10, shown: true },
    fragment: { name: ["shared component", "Shared components"], shape: "square", size: 10, shown: true },
    missing: { name: ["missing file", "Missing files"], shape: "circle", size: 10, shown: true, hollow: true },
    launch: { name: ["launch", "Launches"], shape: "circle", size: 6, shown: false },
    project: { name: ["project file", "Project files"], shape: "square", size: 10, shown: false },
  },
  relations: { runs: { says: "runs" }, includes: { says: "includes" }, launched_from: { says: "launched from", dashed: true } },
  colourings: { campaign: (each) => CAMPAIGN.get(each.id)!, kind: (each) => each.kind },
  says: (each) => [each.label, each.kind],
  wrong: (each) => each.kind === "missing",
};

describe("the model", () => {
  test("only the kinds the style shows at first are drawn, with the lines between them", () => {
    const { scene, kinds } = drawnGraph(GRAPH, STYLE, firstReading(STYLE), THEME);
    expect(scene.dots.map((dot) => dot.id)).not.toContain("launch:sweep-1");
    expect(scene.lines.map((line) => line.says)).toEqual(["runs", "runs", "includes", "includes"]);
    expect(kinds).toEqual([
      { kind: "mission", name: "Missions", count: 1, shown: true }, { kind: "session", name: "Sessions", count: 3, shown: true },
      { kind: "fragment", name: "Shared components", count: 1, shown: true }, { kind: "missing", name: "Missing files", count: 1, shown: true },
      { kind: "launch", name: "Launches", count: 1, shown: false },
    ]);
  });

  test("a graph with a kind or relation its style does not style is refused", () => {
    expect(() => drawnGraph({ ...GRAPH, kinds: [...GRAPH.kinds, "requirements"], relations: [...GRAPH.relations, "installs"] }, STYLE,
      firstReading(STYLE), THEME)).toThrow("the graph's style has no kind requirements, relation installs");
  });

  test("a dot looks as its kind says, larger with more lines, ringed when something is wrong with it", () => {
    const dots = new Map(drawnGraph(GRAPH, STYLE, firstReading(STYLE), THEME).scene.dots.map((dot) => [dot.id, dot]));
    expect(dots.get("file:sweep.yaml")).toMatchObject({ shape: "diamond", size: 12 + 2 * Math.sqrt(3), ring: null, hollow: false,
      says: ["sweep.yaml", "mission"] });
    expect(dots.get("file:gone.yaml")).toMatchObject({ hollow: true, ring: WRONG });
    expect(dots.get("file:lone.yaml")!.size).toBe(10);
  });

  test("the search lights the dots it matches and dims the rest, with their lines", () => {
    const { scene } = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), search: "SMALL" }, THEME);
    expect(scene.dots.filter((dot) => dot.lit).map((dot) => dot.id)).toEqual(["file:small.yaml"]);
    expect(scene.dots.filter((dot) => !dot.dimmed).map((dot) => dot.id)).toEqual(["file:small.yaml"]);
    expect(scene.lines.every((line) => line.dimmed)).toBe(true);
  });

  test("colour groups keep their colours when one is hidden, and the legend counts the kinds shown", () => {
    const first = drawnGraph(GRAPH, STYLE, firstReading(STYLE), THEME);
    const hidden = drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), hiddenGroups: ["vit"] }, THEME);
    expect(first.legend).toEqual([
      { name: "vit", colour: THEME.series(0), count: 4, hidden: false }, { name: "shared", colour: THEME.series(1), count: 1, hidden: false },
      { name: "bert", colour: THEME.series(2), count: 1, hidden: false },
    ]);
    expect(hidden.scene.dots.map((dot) => [dot.id, dot.colour])).toEqual([["file:optimizer.yaml", THEME.series(1)], ["file:lone.yaml", THEME.series(2)]]);
    expect(hidden.legend[0]).toMatchObject({ name: "vit", hidden: true });
  });

  test("a local graph is the dots up to its depth from those it is around, whatever their kind", () => {
    const one = drawnGraph(GRAPH, STYLE, firstReading(STYLE, { ids: ["launch:sweep-1"], depth: 1 }), THEME);
    expect(one.nodes.map((each) => each.id)).toEqual(["file:sweep.yaml", "launch:sweep-1"]);
    const three = drawnGraph(GRAPH, STYLE, firstReading(STYLE, { ids: ["launch:sweep-1"], depth: 3 }), THEME);
    expect(three.nodes.map((each) => each.id)).toEqual(["file:sweep.yaml", "file:small.yaml", "file:large.yaml", "file:optimizer.yaml",
      "launch:sweep-1", "file:gone.yaml"]);
  });

  test("lone dots are left out when asked, but not the one selected", () => {
    const shown = (selected: string | null) => drawnGraph(GRAPH, STYLE, { ...firstReading(STYLE), lone: false, selected }, THEME)
      .nodes.map((each) => each.id);
    expect(shown(null)).not.toContain("file:lone.yaml");
    expect(shown("file:lone.yaml")).toContain("file:lone.yaml");
  });
});

function renderGraph(props: Partial<Parameters<typeof NetworkGraph>[0]> = {}, available = true) {
  const fake = fakeGraphRenderer(available);
  render(
    <MantineProvider>
      <GraphRenderersContext.Provider value={fake.load}>
        <NetworkGraph graph={GRAPH} style={STYLE} label="Files" height={400} {...props} />
      </GraphRenderersContext.Provider>
    </MantineProvider>,
  );
  return fake;
}

const latest = (fake: ReturnType<typeof fakeGraphRenderer>) => fake.drawings.at(-1)!.scenes.at(-1)!;

describe("NetworkGraph", () => {
  test("a dot selected opens the side panel, and one double-clicked is opened", async () => {
    const onOpen = vi.fn();
    const fake = renderGraph({ onOpen, panel: (selected, actions) => (
      <>
        <button onClick={actions.close}>Panel of {selected.label}</button>
        <button onClick={() => actions.select("file:large.yaml")}>Select large</button>
      </>
    ) });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.map((dot) => dot.id)).toContain("file:sweep.yaml");

    act(() => fake.drawings[0]!.select("file:small.yaml"));
    const panel = await screen.findByLabelText("Selected");
    expect(within(panel).getByText("Panel of small.yaml")).toBeTruthy();
    expect(latest(fake).dots.find((dot) => dot.id === "file:small.yaml")!.lit).toBe(true);
    fireEvent.click(within(panel).getByRole("button", { name: "Select large" }));
    expect(await within(panel).findByText("Panel of large.yaml")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Panel of large.yaml" }));
    expect(screen.queryByLabelText("Selected")).toBeNull();

    act(() => fake.drawings[0]!.open("file:sweep.yaml"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "file:sweep.yaml" }));
  });

  test("the search, a hidden colour group and the view's controls reach the drawing", async () => {
    const fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("Search the graph"), { target: { value: "large" } });
    expect(latest(fake).dots.filter((dot) => !dot.dimmed).map((dot) => dot.id)).toEqual(["file:large.yaml"]);

    fireEvent.click(screen.getByRole("button", { name: "bert" }));
    expect(latest(fake).dots.map((dot) => dot.id)).not.toContain("file:lone.yaml");
    expect(screen.getByRole("button", { name: "bert" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Everything in sight" }));
    expect(fake.drawings[0]!.commands).toEqual(["zoomBy 1.4", "reset"]);
  });

  test("the kinds shown are chosen, launches among them", async () => {
    const fake = renderGraph();
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Shown: 4 of 5 kinds" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Launches (1)" }));
    expect(latest(fake).dots.map((dot) => dot.id)).toContain("launch:sweep-1");
    expect(latest(fake).lines.map((line) => line.says)).toContain("launched from");
  });

  test("the List shows the same dots, a row selected and opened", async () => {
    const onOpen = vi.fn();
    renderGraph({ onOpen, panel: (selected) => <span>Panel of {selected.label}</span> });
    fireEvent.click(screen.getByText("List"));
    const list = await screen.findByRole("table", { name: "Shown" });
    expect(within(list).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0]!.textContent))
      .toEqual(["sweep.yaml", "small.yaml", "large.yaml", "optimizer.yaml", "lone.yaml", "gone.yaml"]);
    fireEvent.click(within(list).getByText("lone.yaml"));
    expect(await screen.findByText("Panel of lone.yaml")).toBeTruthy();
    fireEvent.click(within(within(list).getByText("lone.yaml").closest("tr")!).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "file:lone.yaml" }));
  });

  test("a local graph reaches as far as the reader chooses", async () => {
    const fake = renderGraph({ around: ["launch:sweep-1"] });
    await waitFor(() => expect(fake.drawings).toHaveLength(1));
    expect(latest(fake).dots.map((dot) => dot.id)).toEqual(["file:sweep.yaml", "launch:sweep-1"]);
    fireEvent.click(screen.getByText("2 steps"));
    expect(latest(fake).dots.map((dot) => dot.id)).toEqual(["file:sweep.yaml", "file:small.yaml", "file:large.yaml", "launch:sweep-1"]);
  });

  test("a graph its style does not cover says why where it would be drawn", async () => {
    renderGraph({ graph: { ...GRAPH, kinds: [...GRAPH.kinds, "campaign"] } });
    expect((await screen.findByRole("alert")).textContent).toContain("the graph's style has no kind campaign");
  });

  test("a browser that cannot draw says so, and the List still shows the graph", async () => {
    renderGraph({}, false);
    expect(await screen.findByText(/This browser cannot draw the graph/)).toBeTruthy();
    fireEvent.click(screen.getByText("List"));
    expect(await screen.findByRole("table", { name: "Shown" })).toBeTruthy();
  });
});

test("only the graph renderer's adapter knows its drawing library, and pages use the module through its entry", () => {
  const sources = import.meta.glob("../../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const imports = (text: string) => [...text.matchAll(/from\s+"([^"]+)"/g)].map((found) => found[1] as string);
  const library = (name: string) => /^(echarts|echarts-gl|three|plotly|d3-force|cytoscape|sigma)(\/|$)/.test(name);
  const outside = Object.entries(sources).filter(([path]) => !path.startsWith("./") && !path.startsWith("../graphs/"));
  expect(outside.length).toBeGreaterThan(100);
  expect(outside.flatMap(([path, text]) => imports(text).filter((name) => /(^|\/)graphs\/./.test(name)).map((name) => `${path} imports ${name}`)))
    .toEqual([]);
  const libraries = Object.entries(sources).filter(([path]) => path.startsWith("./"))
    .flatMap(([path, text]) => [...new Set(imports(text).filter(library).map((name) => name.split("/")[0]))].map((name) => `${path} imports ${name}`));
  expect(libraries).toEqual(["./renderers/echartsForce.ts imports echarts"]);
});
