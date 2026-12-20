/** A served graph (`GraphView`) as a scene: which dots and lines are shown
 * (the kinds and colour groups the reader shows, the dots around a few
 * when the graph is a local one, lone dots or not), how each looks (by the
 * feature's `GraphStyle`, in the one neon look), what the search and the
 * selection light, which names are written, the rings round groups of dots
 * (by the grouping the reader chose), the tiers, and the legend and filters
 * that say so. Pure: all of the graph logic the drawing and its controls use. */

import type { Model } from "../../api/models";
import { dotColour, NEON_LOOK, ringColour, type Tone, TONE_COLOURS } from "./look";
import { DEFAULT_FORCES, type Forces, type GraphScene, type SceneDot, type SceneLine, type SceneRing } from "./scene";

export type Graph = Model<"GraphView">;
export type GraphNode = Model<"GraphNodeView">;
export type GraphEdge = Model<"GraphEdgeView">;

/** A dot's radius with no lines, how much its lines add (by their square root: its area grows with them), and the most;
 * a dot with a small dot at its middle at least `withCentreDot`, so that dot's colour can be seen. */
const RADIUS = { alone: 3, perLine: 1.5, most: 11, withCentreDot: 5.5 } as const;

export interface KindStyle {
  /** What the filters and the list call this kind of node, one and many: ["mission", "Missions"]. */
  name: [string, string];
  /** Shown until the reader chooses. */
  shown: boolean;
  /** Drawn with a dashed ring (something missing). */
  dashed?: boolean;
  /** Its band when Tiers are on, 0 the top; none: not pulled into one. */
  tier?: number;
}

export interface RelationStyle {
  /** The relation in words, as a line says on hover: "runs", "launched from". */
  says: string;
  dashed?: boolean;
}

/** One group a node is in: its key (unique in the graph) and its name (written on its ring). */
export interface GroupStep {
  key: string;
  name: string;
}

/** How a feature's graph looks: every kind of node and relation the graph may have is styled (a graph with one
 * that is not is refused, never drawn some default way). */
export interface GraphStyle {
  kinds: Record<string, KindStyle>;
  relations: Record<string, RelationStyle>;
  /** The ways dots may be coloured, by what the reader calls each (the first used first): the group a node is
   * in, as the legend names it. */
  colourings: Record<string, (node: GraphNode) => string>;
  /** For a colouring, its groups in the order they take colours (the rest after them, as the graph first has
   * them): so a group has its colour in every graph. */
  colourOrders?: Record<string, string[]>;
  /** For a colouring, the colours of groups that have one of their own (the rest by their order). */
  colours?: Record<string, Record<string, string>>;
  /** The ways dots may be ringed, by what the reader calls each (the first used first): the groups a node is in,
   * outermost first; none: in no ring. */
  groupings?: Record<string, (node: GraphNode) => GroupStep[]>;
  /** What is written beside a dot (short). */
  name: (node: GraphNode) => string;
  /** What a node is, one of them, as the list says it ("analysis mission"); none: its kind's name. */
  what?: (node: GraphNode) => string;
  /** The tone of a small dot at a node's middle (a launch's state); two: its left half's and its right half's;
   * null or none: no such dot. */
  centreDot?: (node: GraphNode) => Tone | readonly [Tone, Tone] | null;
  /** What hovering over a dot says, a line each (its label first). */
  says: (node: GraphNode) => string[];
  /** Whether something is wrong with a node (it is circled). */
  wrong: (node: GraphNode) => boolean;
  /** The groups of states a node may be in (running, failed), in the order the reader is offered them, each with its
   * tone, and the one a node is in (null: in none). None: no filter by state. `under`: the node one is drawn under (an
   * experiment, its launch), kept while it is when the other states are hidden. */
  states?: { groups: { name: string; tone: Tone }[]; of: (node: GraphNode) => string | null; under?: (node: GraphNode) => string | null };
  /** Tiers are on until the reader chooses. */
  tiersAtFirst?: boolean;
}

/** What the reader chose. */
export interface GraphReading {
  /** The kinds shown. */
  kinds: string[];
  /** How dots are coloured: one of the style's `colourings`. */
  colouring: string;
  /** The colour groups hidden. */
  hiddenGroups: string[];
  /** How dots are ringed: one of the style's `groupings`; null: no rings. */
  grouping: string | null;
  /** Dots whose label has this (any case) are lit, the rest dimmed; empty: none. */
  search: string;
  /** The groups of states lit, the rest dimmed or hidden (`GraphStyle.states`); none: no filter. */
  states: string[];
  /** What becomes of the dots in no state chosen: dimmed (none moves), or hidden but for those a chosen one is
   * `under`, dimmed. A dot in no state at all (a file) stays either way. */
  stateMode: "dim" | "hide";
  /** The dot (shown whatever its kind) or the ring of the page the reader is at; null: of none. */
  here: string | null;
  /** The dots of the pages they have been at. */
  visited: string[];
  /** The dot selected (lit; shown whatever its kind or group). */
  selected: string | null;
  /** Only the dots up to `depth` lines from these (a local graph; they are shown whatever their kind); null: all. */
  around: { ids: string[]; depth: number } | null;
  /** Dots with no lines shown are shown too. */
  lone: boolean;
  /** Every dot's name written beside it (else only the lit and the hovered). */
  allNames: boolean;
  /** Dots pulled into bands by kind (the style's `tier`s). */
  tiers: boolean;
  forces: Forces;
}

/** What the reader sees before choosing: the style's kinds shown, its first colouring and grouping. */
export function firstReading(style: GraphStyle, around: GraphReading["around"] = null): GraphReading {
  return {
    kinds: Object.entries(style.kinds).filter(([, kind]) => kind.shown).map(([name]) => name),
    colouring: Object.keys(style.colourings)[0] ?? "",
    grouping: Object.keys(style.groupings ?? {})[0] ?? null,
    hiddenGroups: [], search: "", selected: null, around, lone: true, allNames: false, tiers: style.tiersAtFirst ?? false,
    forces: DEFAULT_FORCES, states: [], stateMode: "dim", here: null, visited: [],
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

export interface StateCount {
  name: string;
  colour: string;
  /** Its nodes of the kinds shown. */
  count: number;
  /** Chosen to be lit. */
  lit: boolean;
}

/** The dots joined to the one the reader is at have their names written when they are no more than this. */
const NAMED_ROUND_HERE = 8;

export interface DrawnGraph {
  scene: GraphScene;
  /** The dots' nodes, in the graph's order. */
  nodes: GraphNode[];
  legend: LegendGroup[];
  kinds: KindCount[];
  /** The groups of states its nodes are in. */
  states: StateCount[];
}

/** The ids `depth` lines or fewer from `ids` (either way along a line), `ids` first, nearest first. */
export function around(edges: GraphEdge[], ids: string[], depth: number): string[] {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]);
    next.set(edge.target, [...(next.get(edge.target) ?? []), edge.source]);
  }
  const reached = new Set(ids);
  let frontier = [...ids];
  for (let step = 0; step < depth && frontier.length > 0; step += 1) {
    const further: string[] = [];
    for (const id of frontier.flatMap((each) => next.get(each) ?? [])) {
      if (reached.has(id)) continue;
      reached.add(id);
      further.push(id);
    }
    frontier = further;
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

/** The rings round the dots' groups (`paths`: each dot's groups, outermost first), and each dot's rings.
 * A group holding the same dots as the one just inside it is one ring with it, their names joined with
 * "/" (a chain of folders is one ring). Then a ring inside another is drawn only when it holds two dots or
 * more (else its dots are its parent's); an outermost one always. `colours`: the outermost groups'. */
function ringsOf(paths: Map<string, GroupStep[]>, colours: Map<string, string>): { rings: SceneRing[]; of: Map<string, string[]> } {
  const total = new Map<string, number>();
  for (const path of paths.values()) for (const step of path) total.set(step.key, (total.get(step.key) ?? 0) + 1);
  const rings = new Map<string, SceneRing>();
  const of = new Map<string, string[]>();
  for (const [id, path] of paths) {
    // Each run of groups holding the same dots, as one: the innermost's key, every name.
    const joined: GroupStep[] = [];
    path.forEach((step, at) => {
      const outer = path[at - 1];
      if (outer && total.get(outer.key) === total.get(step.key)) joined.push({ key: step.key, name: `${joined.pop()!.name}/${step.name}` });
      else joined.push(step);
    });
    const mine: string[] = [];
    joined.forEach((step, at) => {
      if (at > 0 && total.get(step.key)! < 2) return;
      if (!rings.has(step.key)) {
        rings.set(step.key, { id: step.key, name: step.name, parent: mine.at(-1) ?? null, colour: colours.get(path[0]!.key)! });
      }
      mine.push(step.key);
    });
    of.set(id, mine);
  }
  return { rings: [...rings.values()], of };
}

export function drawnGraph(graph: Graph, style: GraphStyle, reading: GraphReading): DrawnGraph {
  checkStyled(graph, style);
  const colouring = style.colourings[reading.colouring] ?? Object.values(style.colourings)[0]!;
  const groupOf = new Map(graph.nodes.map((node) => [node.id, colouring(node)]));
  // A group keeps its colour whatever is shown: by the style's order, then the order the whole graph first has it.
  const groups = [...new Set([...(style.colourOrders?.[reading.colouring] ?? []), ...graph.nodes.map((node) => groupOf.get(node.id)!)])];
  const own = style.colours?.[reading.colouring] ?? {};
  const colourOf = new Map(groups.map((group, slot) => [group, own[group] ?? dotColour(slot)]));

  const kinds = new Set(reading.kinds);
  const hidden = new Set(reading.hiddenGroups);
  const always = new Set([...(reading.selected ? [reading.selected] : []), ...(reading.around?.ids ?? []), ...(reading.here ? [reading.here] : [])]);
  let kept = new Set(graph.nodes.filter((node) => always.has(node.id)
    || (kinds.has(node.kind) && !hidden.has(groupOf.get(node.id)!))).map((node) => node.id));
  if (reading.stateMode === "hide" && reading.states.length > 0 && style.states) {
    const { of, under } = style.states;
    const chosen = graph.nodes.filter((node) => kept.has(node.id) && reading.states.includes(of(node) ?? ""));
    const held = new Set([...chosen.map((node) => node.id), ...chosen.flatMap((node) => under?.(node) ?? [])]);
    kept = new Set(graph.nodes.filter((node) => kept.has(node.id) && (always.has(node.id) || held.has(node.id) || of(node) === null))
      .map((node) => node.id));
  }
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
  const lines = new Map<string, number>();
  for (const edge of edges) for (const end of [edge.source, edge.target]) lines.set(end, (lines.get(end) ?? 0) + 1);

  const grouping = reading.grouping === null ? undefined : style.groupings?.[reading.grouping];
  // An outermost ring keeps its colour whatever is shown: by the order the whole graph first has it.
  const outermost = [...new Set(graph.nodes.flatMap((node) => grouping?.(node)[0]?.key ?? []))];
  const ringed = ringsOf(new Map(grouping ? nodes.map((node) => [node.id, grouping(node)]) : []),
    new Map(outermost.map((key, slot) => [key, ringColour(slot)])));

  const search = reading.search.trim().toLowerCase();
  const lit = new Set(nodes.filter((node) => (search !== "" && node.label.toLowerCase().includes(search)) || node.id === reading.selected)
    .map((node) => node.id));
  const stateOf = new Map(nodes.map((node) => [node.id, style.states?.of(node) ?? null]));
  const dimmedDot = (id: string) => id !== reading.here && id !== reading.selected
    && ((search !== "" && !lit.has(id)) || (reading.states.length > 0 && !reading.states.includes(stateOf.get(id) ?? "")));
  const visited = new Set(reading.visited);
  const near = reading.here === null ? [] : around(edges, [reading.here], 1).slice(1);
  const named = new Set([...visited, ...(reading.here ? [reading.here] : []), ...(near.length <= NAMED_ROUND_HERE ? near : [])]);
  const dots: SceneDot[] = nodes.map((node) => {
    const kind = style.kinds[node.kind]!;
    const tone = style.centreDot?.(node) ?? null;
    return {
      id: node.id, label: node.label, name: style.name(node),
      size: 2 * Math.max(tone === null ? 0 : RADIUS.withCentreDot,
        Math.min(RADIUS.most, RADIUS.alone + RADIUS.perLine * Math.sqrt(lines.get(node.id) ?? 0))),
      colour: colourOf.get(groupOf.get(node.id)!)!, dashed: kind.dashed ?? false, wrong: style.wrong(node),
      centreDot: tone === null ? null : typeof tone === "string" ? TONE_COLOURS[tone] : [TONE_COLOURS[tone[0]], TONE_COLOURS[tone[1]]],
      lit: lit.has(node.id), dimmed: dimmedDot(node.id), named: reading.allNames || lit.has(node.id) || named.has(node.id),
      ...(named.has(node.id) && node.id !== reading.here && !reading.allNames && !lit.has(node.id) ? { nameGivesWay: true } : {}),
      ...(node.id === reading.here ? { mark: "here" as const } : visited.has(node.id) ? { mark: "visited" as const } : {}),
      says: style.says(node), tier: reading.tiers ? kind.tier ?? null : null, rings: ringed.of.get(node.id) ?? [],
    };
  });
  const dimmed = new Set(dots.filter((dot) => dot.dimmed).map((dot) => dot.id));
  const sceneLines: SceneLine[] = edges.map((edge) => ({
    source: edge.source, target: edge.target, says: style.relations[edge.relation]!.says,
    dashed: style.relations[edge.relation]!.dashed ?? false, dimmed: dimmed.has(edge.source) || dimmed.has(edge.target),
  }));

  const counted = graph.nodes.filter((node) => kinds.has(node.kind));
  return {
    scene: { dots, lines: sceneLines, look: NEON_LOOK, forces: reading.forces,
      rings: ringed.rings.map((ring) => (ring.id === reading.here ? { ...ring, mark: "here" as const } : ring)) },
    nodes,
    legend: groups.map((group) => ({
      name: group, colour: colourOf.get(group)!, hidden: hidden.has(group),
      count: counted.filter((node) => groupOf.get(node.id) === group).length,
    })).filter((group) => group.count > 0 || group.hidden),
    kinds: graph.kinds.map((kind) => ({
      kind, name: style.kinds[kind]!.name[1], count: graph.nodes.filter((node) => node.kind === kind).length, shown: kinds.has(kind),
    })).filter((kind) => kind.count > 0),
    states: (style.states?.groups ?? []).map(({ name, tone }) => ({
      name, colour: TONE_COLOURS[tone], count: counted.filter((node) => style.states!.of(node) === name).length, lit: reading.states.includes(name),
    })).filter((state) => state.count > 0 || state.lit),
  };
}
