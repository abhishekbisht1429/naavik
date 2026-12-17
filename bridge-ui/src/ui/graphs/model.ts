/** A served graph (`GraphView`) as a scene: which dots and lines are shown
 * (the kinds and colour groups the reader shows, the dots around a few
 * when the graph is a local one, lone dots or not), how each looks (by the
 * feature's `GraphStyle`), what the search and the selection light, and
 * the legend and filters that say so. Pure: all of the graph logic the
 * drawing and its controls use. */

import type { Model } from "../../api/models";
import type { FigureTheme } from "../figures";
import { DEFAULT_FORCES, type DotShape, type Forces, type GraphScene, type SceneDot, type SceneLine } from "./scene";

export type Graph = Model<"GraphView">;

/** The ring round a dot something is wrong with: the figures' red, in every scheme. */
export const WRONG = "#e34948";
export type GraphNode = Model<"GraphNodeView">;
export type GraphEdge = Model<"GraphEdgeView">;

export interface KindStyle {
  /** What the filters and the list call this kind of node, one and many: ["mission", "Missions"]. */
  name: [string, string];
  shape: DotShape;
  /** Its dot's diameter with no lines; each line makes it larger. */
  size: number;
  /** Shown until the reader chooses. */
  shown: boolean;
  /** Drawn as an outline only (something missing). */
  hollow?: boolean;
}

export interface RelationStyle {
  /** The relation in words, as a line says on hover: "runs", "launched from". */
  says: string;
  dashed?: boolean;
}

/** How a feature's graph looks: every kind of node and relation the graph may have is styled (a graph with one
 * that is not is refused, never drawn some default way). */
export interface GraphStyle {
  kinds: Record<string, KindStyle>;
  relations: Record<string, RelationStyle>;
  /** The ways dots may be coloured, by what the reader calls each (the first used first): the group a node is
   * in, as the legend names it. */
  colourings: Record<string, (node: GraphNode) => string>;
  /** What hovering over a dot says, a line each (its label first). */
  says: (node: GraphNode) => string[];
  /** Whether something is wrong with a node (it is ringed). */
  wrong: (node: GraphNode) => boolean;
}

/** What the reader chose. */
export interface GraphReading {
  /** The kinds shown. */
  kinds: string[];
  /** How dots are coloured: one of the style's `colourings`. */
  colouring: string;
  /** The colour groups hidden. */
  hiddenGroups: string[];
  /** Dots whose label has this (any case) are lit, the rest dimmed; empty: none. */
  search: string;
  /** The dot selected (lit; shown whatever its kind or group). */
  selected: string | null;
  /** Only the dots up to `depth` lines from these (a local graph; they are shown whatever their kind); null: all. */
  around: { ids: string[]; depth: number } | null;
  /** Dots with no lines shown are shown too. */
  lone: boolean;
  forces: Forces;
}

/** What the reader sees before choosing: the style's kinds shown, its first colouring. */
export function firstReading(style: GraphStyle, around: GraphReading["around"] = null): GraphReading {
  return {
    kinds: Object.entries(style.kinds).filter(([, kind]) => kind.shown).map(([name]) => name),
    colouring: Object.keys(style.colourings)[0] ?? "",
    hiddenGroups: [], search: "", selected: null, around, lone: true, forces: DEFAULT_FORCES,
  };
}

export interface LegendGroup {
  name: string;
  colour: string;
  /** Its nodes of the kinds shown. */
  count: number;
  hidden: boolean;
}

export interface KindCount {
  kind: string;
  name: string;
  count: number;
  shown: boolean;
}

export interface DrawnGraph {
  scene: GraphScene;
  /** The dots' nodes, in the graph's order. */
  nodes: GraphNode[];
  legend: LegendGroup[];
  kinds: KindCount[];
}

/** The ids `depth` lines or fewer from `ids` (either way along a line), `ids` first, nearest first. */
export function around(edges: GraphEdge[], ids: string[], depth: number): string[] {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]);
    next.set(edge.target, [...(next.get(edge.target) ?? []), edge.source]);
  }
  const reached = new Set(ids);
  let ring = [...ids];
  for (let step = 0; step < depth && ring.length > 0; step += 1) {
    const further: string[] = [];
    for (const id of ring.flatMap((each) => next.get(each) ?? [])) {
      if (reached.has(id)) continue;
      reached.add(id);
      further.push(id);
    }
    ring = further;
  }
  return [...reached];
}

/** Refuses a graph with a kind or relation `style` does not style. */
function checkStyled(graph: Graph, style: GraphStyle): void {
  const kinds = graph.kinds.filter((kind) => !(kind in style.kinds));
  const relations = graph.relations.filter((relation) => !(relation in style.relations));
  if (kinds.length > 0 || relations.length > 0) {
    throw new Error(`the graph's style has no ${[...kinds.map((kind) => `kind ${kind}`), ...relations.map((relation) => `relation ${relation}`)].join(", ")}`);
  }
  if (!(Object.keys(style.colourings).length > 0)) throw new Error("the graph's style has no colouring");
}

export function drawnGraph(graph: Graph, style: GraphStyle, reading: GraphReading, theme: FigureTheme): DrawnGraph {
  checkStyled(graph, style);
  const colouring = style.colourings[reading.colouring] ?? Object.values(style.colourings)[0]!;
  const groupOf = new Map(graph.nodes.map((node) => [node.id, colouring(node)]));
  // A group keeps its colour whatever is shown: by the order the whole graph first has it.
  const groups = [...new Set(graph.nodes.map((node) => groupOf.get(node.id)!))];
  const colourOf = new Map(groups.map((group, slot) => [group, theme.series(slot)]));
  const degree = new Map<string, number>();
  for (const edge of graph.edges) for (const end of [edge.source, edge.target]) degree.set(end, (degree.get(end) ?? 0) + 1);

  const kinds = new Set(reading.kinds);
  const hidden = new Set(reading.hiddenGroups);
  const always = new Set([...(reading.selected ? [reading.selected] : []), ...(reading.around?.ids ?? [])]);
  let kept = new Set(graph.nodes.filter((node) => always.has(node.id)
    || (kinds.has(node.kind) && !hidden.has(groupOf.get(node.id)!))).map((node) => node.id));
  let edges = graph.edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target));
  if (reading.around) {
    const near = new Set(around(edges, reading.around.ids, reading.around.depth));
    kept = new Set([...kept].filter((id) => near.has(id)));
    edges = edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target));
  }
  if (!reading.lone) {
    const joined = new Set(edges.flatMap((edge) => [edge.source, edge.target]));
    kept = new Set([...kept].filter((id) => joined.has(id) || always.has(id)));
  }
  const nodes = graph.nodes.filter((node) => kept.has(node.id));

  const search = reading.search.trim().toLowerCase();
  const lit = new Set(nodes.filter((node) => (search !== "" && node.label.toLowerCase().includes(search)) || node.id === reading.selected)
    .map((node) => node.id));
  const dimming = search !== "";
  const dots: SceneDot[] = nodes.map((node) => {
    const kind = style.kinds[node.kind]!;
    return {
      id: node.id, label: node.label, shape: kind.shape, size: kind.size + 2 * Math.sqrt(degree.get(node.id) ?? 0),
      colour: colourOf.get(groupOf.get(node.id)!)!, hollow: kind.hollow ?? false,
      ring: style.wrong(node) ? WRONG : null, lit: lit.has(node.id), dimmed: dimming && !lit.has(node.id),
      says: style.says(node),
    };
  });
  const dimmed = new Set(dots.filter((dot) => dot.dimmed).map((dot) => dot.id));
  const lines: SceneLine[] = edges.map((edge) => ({
    source: edge.source, target: edge.target, says: style.relations[edge.relation]!.says,
    dashed: style.relations[edge.relation]!.dashed ?? false, dimmed: dimmed.has(edge.source) || dimmed.has(edge.target),
  }));

  const counted = graph.nodes.filter((node) => kinds.has(node.kind));
  return {
    scene: { dots, lines, look: { text: theme.text, line: theme.grid, surface: theme.readout.surface }, forces: reading.forces },
    nodes,
    legend: groups.map((group) => ({
      name: group, colour: colourOf.get(group)!, hidden: hidden.has(group),
      count: counted.filter((node) => groupOf.get(node.id) === group).length,
    })).filter((group) => group.count > 0 || group.hidden),
    kinds: graph.kinds.map((kind) => ({
      kind, name: style.kinds[kind]!.name[1], count: graph.nodes.filter((node) => node.kind === kind).length, shown: kinds.has(kind),
    })).filter((kind) => kind.count > 0),
  };
}
