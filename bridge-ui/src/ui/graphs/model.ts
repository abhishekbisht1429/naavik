/** A served graph (`GraphView`) as a scene: which dots and lines are shown
 * (the kinds and colour groups the reader shows, the dots around a few
 * when the graph is a local one, lone dots or not), how each looks (by the
 * feature's `GraphStyle`, in the one neon look), what the search and the
 * selection light, which names are written, the rings round groups of dots
 * (of the kinds the reader switched on), the tiers, and the legend and filters
 * that say so. Pure: all of the graph logic the drawing and its controls use. */

import type { Model } from "../../api/models";
import { dotColour, NEON_LOOK, ringColour, type Tone, TONE_COLOURS } from "./look";
import { DEFAULT_FORCES, type Forces, type GraphScene, type LinePattern, type SceneDot, type SceneLine, type SceneRing } from "./scene";

export type Graph = Model<"GraphView">;
export type GraphNode = Model<"GraphNodeView">;
export type GraphEdge = Model<"GraphEdgeView">;

/** A dot of a kind with no tier: its radius with no lines, how much its lines add (by their square root: its area grows
 * with them), and the most; any dot with a small dot at its middle at least `withCentreDot`, so that dot's colour can
 * be seen. */
const RADIUS = { alone: 3, perLine: 1.5, most: 11, withCentreDot: 5.5 } as const;
/** A dot of a kind with a tier: its radius with nothing under it, how much each doubling of what lies under it adds
 * (`under`), and the most. */
const UNDER = { least: 4, perDoubling: 1.5, most: 20 } as const;

/** How many dots lie under each dot of a kind with a tier (`tierOf`): those of later tiers it reaches by lines going
 * down the tiers, each counted once (a session several missions run is under each of them), among `nodes` and the
 * `edges` between them. Every kind's tier counts, tiers drawn or not. */
function under(nodes: readonly GraphNode[], edges: readonly GraphEdge[], tierOf: (node: GraphNode) => number | undefined): Map<string, number> {
  const tier = new Map(nodes.flatMap((node) => {
    const own = tierOf(node);
    return own === undefined ? [] : [[node.id, own] as const];
  }));
  const down = new Map<string, string[]>([...tier.keys()].map((id) => [id, []]));
  for (const edge of edges) {
    const [one, other] = [tier.get(edge.source), tier.get(edge.target)];
    if (one === undefined || other === undefined || one === other) continue;
    const [up, below] = one < other ? [edge.source, edge.target] : [edge.target, edge.source];
    down.get(up)!.push(below);
  }
  // From the last tier up, so what lies under each dot below is known.
  const beneath = new Map<string, ReadonlySet<string>>();
  const nothing: ReadonlySet<string> = new Set();
  for (const id of [...tier.keys()].sort((a, b) => tier.get(b)! - tier.get(a)!)) {
    const below = down.get(id)!;
    if (below.length === 0) { beneath.set(id, nothing); continue; }
    const all = new Set<string>();
    for (const each of below) { all.add(each); for (const deeper of beneath.get(each)!) all.add(deeper); }
    beneath.set(id, all);
  }
  return new Map([...beneath].map(([id, all]) => [id, all.size]));
}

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
  /** Its lines' pattern and colour, so relations not solid are told apart by both (the legend's key shows them);
   * none: dashes when `dashed`, and the graph's line colour. */
  pattern?: LinePattern;
  colour?: string;
}

/** A group a node is in, with the kind of ring it is. */
type KindStep = GroupStep & { kind: string };

/** One group a node is in: its key (unique in the graph) and its name (written on its ring). Its ring is drawn round
 * `least` dots or more (else its dots are in the ring outside it); at first 2, or 1 for an outermost one. Its ring is
 * in `colour` (the dot it is about's, say); none: its kind's (`GraphStyle.ringColours`). */
export interface GroupStep {
  key: string;
  name: string;
  least?: number;
  colour?: string;
  /** Never one ring with the group just inside it, also when they hold the same dots: a mission's ring stays round
   * its only launch's (a mission with no file of its own is no less a mission than its launch is a launch). */
  apart?: boolean;
  /** With tiers, the tier its ring stands for (`SceneRing.tier`): a mission's ring, the missions', also when its
   * mission's dot is not in it (gone, or in no ring of its own). */
  tier?: number;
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
  /** For a colouring, the tone a dot takes of its own instead of its group's colour (an experiment its state's);
   * null: its group's. The legend shows the colours its group's dots take. */
  ownTones?: Record<string, (node: GraphNode) => Tone | null>;
  /** The kinds of ring dots may be in, outermost first, each switched on or off by the reader (the first on at
   * first): the groups of that kind a node is in, outermost first; none: in no ring of it. A node's rings are those
   * of the kinds switched on, in this order: with an outer kind off, the inner rings take its place. */
  groupings?: Record<string, (node: GraphNode) => GroupStep[]>;
  /** What the reader calls each kind of ring ("Campaigns"); none: its key. */
  ringNames?: Record<string, string>;
  /** Each kind of ring's colour, the same in every group but those giving their own (`GroupStep.colour`); a kind
   * without one takes `RING_COLOURS` by its place in `groupings`. */
  ringColours?: Record<string, string>;
  /** The colours a kind's rings take when its groups give their own, as View's key shows them; none: its kind's. */
  ringSwatches?: Record<string, string[]>;
  /** What is written beside a dot (short). */
  name: (node: GraphNode) => string;
  /** What a node is, one of them, as the list says it ("analysis mission"); none: its kind's name. */
  what?: (node: GraphNode) => string;
  /** The tone of a small dot at a node's middle (a launch's state); two: its left half's and its right half's;
   * null or none: no such dot. */
  centreDot?: (node: GraphNode) => Tone | readonly [Tone, Tone] | null;
  /** What hovering over a dot says, a line each (its label first). */
  says: (node: GraphNode) => string[];
  /** Whether a node is at work now (a launch running): its dot glows, pulsing. None: none is. */
  busy?: (node: GraphNode) => boolean;
  /** Whether something is wrong with a node (it is circled). */
  wrong: (node: GraphNode) => boolean;
  /** The groups of states a node may be in (running, failed), in the order the reader is offered them, each with its
   * tone, and the one a node is in (null: in none). None: no filter by state. `under`: the node one is drawn under (an
   * experiment, its launch), kept while it is when the other states are hidden. */
  states?: { groups: { name: string; tone: Tone }[]; of: (node: GraphNode) => string | null; under?: (node: GraphNode) => string | null };
  /** Tiers are on until the reader chooses. */
  tiersAtFirst?: boolean;
  /** The kinds of ring on until the reader chooses; none: the first of `groupings`. */
  ringsAtFirst?: string[];
  /** Every dot's name is written until the reader chooses (a graph of few dots, read by their names). */
  namesAtFirst?: boolean;
}

/** What the reader chose. */
export interface GraphReading {
  /** The kinds shown. */
  kinds: string[];
  /** How dots are coloured: one of the style's `colourings`. */
  colouring: string;
  /** The colour groups hidden. */
  hiddenGroups: string[];
  /** The kinds of ring switched on (of the style's `groupings`); none: no rings. */
  rings: string[];
  /** Dots whose label has this (any case) are lit, the rest dimmed; empty: none. */
  search: string;
  /** The groups of states lit, the rest dimmed (`GraphStyle.states`); none: no filter. A dot in no state (a file) is
   * never dimmed by it. */
  states: string[];
  /** The dots lit by what the page picked (lit tags' selections), each with the colours of the glow round it (its lit
   * tags', in the order lit; none: lit, but not in one), the rest dimmed; while there is one, no dot glows in its own
   * colour. Null: none picked. */
  spotlight: ReadonlyMap<string, readonly string[]> | null;
  /** The groups of states hidden: their dots are not drawn, nor those drawn `under` one (a launch hidden takes its
   * experiments); the page the reader is at, the dot selected and a local graph's own dots stay. */
  hiddenStates: string[];
  /** The dot (shown whatever its kind) or the ring of the page the reader is at; null: of none. */
  here: string | null;
  /** The dots of the pages they have been at. */
  visited: string[];
  /** The dot selected (lit; shown whatever its kind or group). */
  selected: string | null;
  /** The dots the page picked (by id), each ringed as picked and named; none given: none. */
  picked?: ReadonlySet<string>;
  /** Only the dots up to `depth` lines from these (a local graph; they are shown whatever their kind); null: all. */
  around: { ids: string[]; depth: number } | null;
  /** Dots with no lines shown are shown too. */
  lone: boolean;
  /** Every dot's name written beside it (else only the lit and the hovered). */
  allNames: boolean;
  /** Dots laid out by kind (the style's `tier`s) on circles round each ring's middle. */
  tiers: boolean;
  forces: Forces;
}

/** What the reader sees before choosing: the style's kinds shown, its first colouring and its kinds of ring at first
 * (its first kind, unless it says), no state lit or hidden. */
export function firstReading(style: GraphStyle, around: GraphReading["around"] = null): GraphReading {
  return {
    kinds: Object.entries(style.kinds).filter(([, kind]) => kind.shown).map(([name]) => name),
    colouring: Object.keys(style.colourings)[0] ?? "",
    rings: style.ringsAtFirst?.filter((kind) => kind in (style.groupings ?? {})) ?? Object.keys(style.groupings ?? {}).slice(0, 1),
    hiddenGroups: [], search: "", selected: null, around, lone: true, allNames: style.namesAtFirst ?? false, tiers: style.tiersAtFirst ?? false,
    forces: DEFAULT_FORCES, states: [], hiddenStates: [], here: null, visited: [], spotlight: null,
  };
}

export interface LegendGroup {
  name: string;
  colour: string;
  /** When some of its dots take a tone of their own: every colour its dots take, its own colour among them only
   * when a dot has it. */
  colours?: string[];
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

/** A relation's lines as the legend's key shows them: in words, pattern (null: solid) and colour (null: the graph's). */
export interface LineKind {
  says: string;
  pattern: LinePattern | null;
  colour: string | null;
}

export interface DrawnGraph {
  scene: GraphScene;
  /** The dots' nodes, in the graph's order. */
  nodes: GraphNode[];
  legend: LegendGroup[];
  /** The relations drawn with a pattern or a colour of their own, once each, as the legend's key shows them. */
  lineKinds: LineKind[];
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
 * "/" (a chain of folders is one ring), unless it is to stay apart (`GroupStep.apart`). Then a ring is drawn only round its group's `least` dots or more (else its
 * dots are its parent's): two for one inside another, one for an outermost one. A ring's colour is its kind's (`colourOf`; a
 * joined ring's, the inner kind's). */
function ringsOf(paths: Map<string, KindStep[]>, colourOf: ReadonlyMap<string, string>, tiers: boolean): { rings: SceneRing[]; of: Map<string, string[]> } {
  const total = new Map<string, number>();
  for (const path of paths.values()) for (const step of path) total.set(step.key, (total.get(step.key) ?? 0) + 1);
  const rings = new Map<string, SceneRing>();
  const of = new Map<string, string[]>();
  for (const [id, path] of paths) {
    // Each run of groups holding the same dots, as one: the innermost's key, every name.
    const joined: KindStep[] = [];
    path.forEach((step, at) => {
      const outer = path[at - 1];
      if (outer && !outer.apart && total.get(outer.key) === total.get(step.key)) {
        // One ring for both, drawn where either would be.
        const was = joined.pop()!;
        const least = was.least === undefined || step.least === undefined ? undefined : Math.min(was.least, step.least);
        joined.push({ key: step.key, name: `${was.name}/${step.name}`, kind: step.kind, ...(least === undefined ? {} : { least }),
          ...(step.colour === undefined ? {} : { colour: step.colour }), ...(step.tier === undefined ? {} : { tier: step.tier }) });
      }
      else joined.push(step);
    });
    const mine: string[] = [];
    joined.forEach((step, at) => {
      if (total.get(step.key)! < (step.least ?? (at > 0 ? 2 : 1))) return;
      if (!rings.has(step.key)) {
        rings.set(step.key, { id: step.key, name: step.name, parent: mine.at(-1) ?? null, colour: step.colour ?? colourOf.get(step.kind)!,
          ...(tiers && step.tier !== undefined ? { tier: step.tier } : {}) });
      }
      mine.push(step.key);
    });
    of.set(id, mine);
  }
  return { rings: [...rings.values()], of };
}

/** Each kind of ring's colour (`GraphStyle.ringColours`, else `RING_COLOURS` by its place), in the style's order. */
export function ringKindColours(style: GraphStyle): ReadonlyMap<string, string> {
  return new Map(Object.keys(style.groupings ?? {}).map((kind, slot) => [kind, style.ringColours?.[kind] ?? ringColour(slot)]));
}

export function drawnGraph(graph: Graph, style: GraphStyle, reading: GraphReading): DrawnGraph {
  checkStyled(graph, style);
  const colouring = style.colourings[reading.colouring] ?? Object.values(style.colourings)[0]!;
  const groupOf = new Map(graph.nodes.map((node) => [node.id, colouring(node)]));
  // A group keeps its colour whatever is shown: by the style's order, then the order the whole graph first has it.
  const groups = [...new Set([...(style.colourOrders?.[reading.colouring] ?? []), ...graph.nodes.map((node) => groupOf.get(node.id)!)])];
  const own = style.colours?.[reading.colouring] ?? {};
  const colourOf = new Map(groups.map((group, slot) => [group, own[group] ?? dotColour(slot)]));
  const ownTone = style.ownTones?.[reading.colouring];
  const colourOfNode = (node: GraphNode) => {
    const tone = ownTone?.(node) ?? null;
    return tone === null ? colourOf.get(groupOf.get(node.id)!)! : TONE_COLOURS[tone];
  };

  const kinds = new Set(reading.kinds);
  const hidden = new Set(reading.hiddenGroups);
  const always = new Set([...(reading.selected ? [reading.selected] : []), ...(reading.around?.ids ?? []), ...(reading.here ? [reading.here] : [])]);
  let kept = new Set(graph.nodes.filter((node) => always.has(node.id)
    || (kinds.has(node.kind) && !hidden.has(groupOf.get(node.id)!))).map((node) => node.id));
  if (reading.hiddenStates.length > 0 && style.states) {
    const { of, under } = style.states;
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const hiddenState = (node: GraphNode | undefined) => node !== undefined && !always.has(node.id)
      && reading.hiddenStates.includes(of(node) ?? "");
    // Its own state hidden, or that of the node it is drawn under (a launch's experiments go with it).
    const goes = (node: GraphNode) => hiddenState(node) || (!always.has(node.id) && hiddenState(byId.get(under?.(node) ?? "")));
    kept = new Set([...kept].filter((id) => !goes(byId.get(id)!)));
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
  // A dot's size: how much lies under it in what is shown (its kind's tier, whether tiers are drawn or not); one of a
  // kind with no tier, how many lines it has.
  const beneath = under(nodes, edges, (node) => style.kinds[node.kind]!.tier);
  const radiusOf = (id: string) => {
    const count = beneath.get(id);
    return count === undefined ? Math.min(RADIUS.most, RADIUS.alone + RADIUS.perLine * Math.sqrt(lines.get(id) ?? 0))
      : Math.min(UNDER.most, UNDER.least + UNDER.perDoubling * Math.log2(1 + count));
  };

  const ringKinds = Object.entries(style.groupings ?? {}).filter(([kind]) => reading.rings.includes(kind));
  // A node's groups of every kind switched on, outermost first (a group a kind repeats, once).
  const pathOf = (node: GraphNode) => {
    const path = new Map<string, KindStep>();
    for (const [kind, steps] of ringKinds) {
      for (const step of steps(node)) if (!path.has(step.key)) path.set(step.key, { ...step, kind });
    }
    return [...path.values()];
  };
  const ringed = ringsOf(new Map(ringKinds.length > 0 ? nodes.map((node) => [node.id, pathOf(node)]) : []), ringKindColours(style), reading.tiers);

  const search = reading.search.trim().toLowerCase();
  const matches = (node: GraphNode) => node.label.toLowerCase().includes(search) || style.name(node).toLowerCase().includes(search);
  const lit = new Set(nodes.filter((node) => (search !== "" && matches(node)) || node.id === reading.selected)
    .map((node) => node.id));
  const stateOf = new Map(nodes.map((node) => [node.id, style.states?.of(node) ?? null]));
  const spotlight = reading.spotlight;
  const dimmedDot = (id: string) => id !== reading.here && id !== reading.selected
    && ((search !== "" && !lit.has(id)) || (reading.states.length > 0 && !reading.states.includes(stateOf.get(id) ?? ""))
      || (spotlight !== null && !spotlight.has(id)));
  const visited = new Set(reading.visited);
  const near = reading.here === null ? [] : around(edges, [reading.here], 1).slice(1);
  const named = new Set([...visited, ...(reading.here ? [reading.here] : []), ...(near.length <= NAMED_ROUND_HERE ? near : []), ...(reading.picked ?? [])]);
  const dots: SceneDot[] = nodes.map((node) => {
    const kind = style.kinds[node.kind]!;
    const tone = style.centreDot?.(node) ?? null;
    return {
      id: node.id, label: node.label, name: style.name(node),
      size: 2 * Math.max(tone === null ? 0 : RADIUS.withCentreDot, radiusOf(node.id)),
      colour: colourOfNode(node), dashed: kind.dashed ?? false, wrong: style.wrong(node),
      centreDot: tone === null ? null : typeof tone === "string" ? TONE_COLOURS[tone] : [TONE_COLOURS[tone[0]], TONE_COLOURS[tone[1]]],
      lit: lit.has(node.id), dimmed: dimmedDot(node.id), named: reading.allNames || lit.has(node.id) || named.has(node.id),
      ...(named.has(node.id) && node.id !== reading.here && !reading.allNames && !lit.has(node.id) ? { nameGivesWay: true } : {}),
      ...(node.id === reading.here ? { mark: "here" as const } : visited.has(node.id) ? { mark: "visited" as const } : {}),
      says: style.says(node), tier: reading.tiers ? kind.tier ?? null : null, rings: ringed.of.get(node.id) ?? [],
      ...(style.busy?.(node) ? { busy: true } : {}),
      ...(reading.picked?.has(node.id) ? { picked: true } : {}),
      ...(spotlight !== null ? { glow: [...(spotlight.get(node.id) ?? [])] } : {}),
    };
  });
  const dimmed = new Set(dots.filter((dot) => dot.dimmed).map((dot) => dot.id));
  const sceneLines: SceneLine[] = edges.map((edge) => {
    const relation = style.relations[edge.relation]!;
    return {
      source: edge.source, target: edge.target, says: relation.says,
      dashed: (relation.dashed ?? false) || relation.pattern !== undefined, dimmed: dimmed.has(edge.source) || dimmed.has(edge.target),
      ...(relation.pattern ? { pattern: relation.pattern } : {}), ...(relation.colour ? { colour: relation.colour } : {}),
    };
  });
  const lineKinds = [...new Map(sceneLines.filter((line) => line.dashed || line.colour)
    .map((line) => [line.says, { says: line.says, pattern: line.pattern ?? (line.dashed ? "dashed" as const : null), colour: line.colour ?? null }]))
    .values()];

  const counted = graph.nodes.filter((node) => kinds.has(node.kind));
  return {
    scene: { dots, lines: sceneLines, look: NEON_LOOK, forces: reading.forces,
      rings: ringed.rings.map((ring) => (ring.id === reading.here ? { ...ring, mark: "here" as const } : ring)) },
    nodes,
    lineKinds,
    legend: groups.map((group) => {
      const its = counted.filter((node) => groupOf.get(node.id) === group);
      const toned = ownTone !== undefined && its.some((node) => ownTone(node) !== null);
      return {
        name: group, colour: colourOf.get(group)!, hidden: hidden.has(group), count: its.length,
        // In the tones' order, its own colour last: the same order in every graph.
        ...(toned ? { colours: [...Object.values(TONE_COLOURS), colourOf.get(group)!].filter((colour) => its.some((node) => colourOfNode(node) === colour)) } : {}),
      };
    }).filter((group) => group.count > 0 || group.hidden),
    kinds: graph.kinds.map((kind) => ({
      kind, name: style.kinds[kind]!.name[1], count: graph.nodes.filter((node) => node.kind === kind).length, shown: kinds.has(kind),
    })).filter((kind) => kind.count > 0),
    states: (style.states?.groups ?? []).map(({ name, tone }) => ({
      name, colour: TONE_COLOURS[tone], count: counted.filter((node) => style.states!.of(node) === name).length, lit: reading.states.includes(name),
    })).filter((state) => state.count > 0 || state.lit || reading.hiddenStates.includes(state.name)),
  };
}
