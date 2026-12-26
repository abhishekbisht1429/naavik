/** The components of sides compared (`/comparisons/components`: the sides' session graphs laid over each other),
 * read for the page: how far apart two sides' settings are, which sides are joined in the picture of all of them,
 * and two sides' components as a graph `ui/graphs` draws: a ring per component in the session graph's colour for
 * its kind, one both have in the open space (glowing, with how many of its settings differ, where the two do not
 * agree on it), one only a side has inside that side's ring, the arrows in the session graph's colours (dashed
 * where only one of the two has it). Pure. */

import type { Model } from "../../../api/models";
import type { Graph, GraphStyle, KindStyle } from "../../../ui/graphs";
import { ARROW_NEON, type ArrowKind, KIND_NEON } from "../../../ui/sessionPalette";
import { plural } from "../../missions/describe";
import type { Sides } from "../sides";

export type Compared = Model<"ComponentsComparedView">;
export type ComparedNode = Model<"ComponentNodeView">;
export type ComparedEdge = Model<"ComponentEdgeView">;
type Difference = Pick<Sides["differences"][number], "fact" | "groups" | "lacking">;

/** Two sides, by their places among the sides compared: the one read against (drawn first) and the other. */
export type Pair = readonly [number, number];

/** Whether two sides are apart on a setting: they are in different groups of those that agree on it, or one of
 * them alone is without it. */
export function apartOn(difference: Difference, a: number, b: number): boolean {
  const group = (side: number) => difference.groups.findIndex((members) => members.includes(side));
  return group(a) !== group(b);
}

/** The settings two sides are apart on (by their places among the answer's `facts`). */
export function settingsApart(differences: readonly Difference[], a: number, b: number): number[] {
  return differences.filter((difference) => apartOn(difference, a, b)).map((difference) => difference.fact);
}

/** A line of the picture of all the sides: two sides and how many settings apart they are. */
export interface SidesLine {
  a: number;
  b: number;
  apart: number;
}

/** The lines of the picture of `count` sides: each side joined to the side (or sides, where several are as near)
 * it differs least from, once each. */
export function nearestLines(differences: readonly Difference[], count: number): SidesLine[] {
  const apart = (a: number, b: number) => settingsApart(differences, a, b).length;
  const lines = new Map<string, SidesLine>();
  for (let side = 0; side < count; side += 1) {
    const others = [...Array(count).keys()].filter((other) => other !== side);
    const least = Math.min(...others.map((other) => apart(side, other)));
    for (const other of others) {
      if (apart(side, other) !== least) continue;
      const [a, b] = side < other ? [side, other] : [other, side];
      lines.set(`${a}-${b}`, { a, b, apart: least });
    }
  }
  return [...lines.values()].sort((one, other) => one.a - other.a || one.b - other.b);
}

/** A component among two sides: where it is (`both`, or the one of the two that has it, by its place among the
 * sides), whether the two agree on all its settings (`same`: only of one both have), and the settings they are
 * apart on. */
export interface PairNode {
  node: ComparedNode;
  where: "both" | number;
  same: boolean;
  apart: number[];
}

/** The components of the two sides (one neither has is left out), in the answer's order. */
export function pairNodes(compared: Pick<Compared, "nodes">, differences: readonly Difference[], [a, b]: Pair): PairNode[] {
  const byFact = new Map(differences.map((difference) => [difference.fact, difference]));
  return compared.nodes.flatMap((node): PairNode[] => {
    const [inA, inB] = [node.sides.includes(a), node.sides.includes(b)];
    if (!inA && !inB) return [];
    if (!(inA && inB)) return [{ node, where: inA ? a : b, same: false, apart: [] }];
    const group = (side: number) => node.groups.findIndex((members) => members.includes(side));
    const apart = node.facts.filter((fact) => { const difference = byFact.get(fact); return difference !== undefined && apartOn(difference, a, b); });
    return [{ node, where: "both", same: group(a) === group(b), apart }];
  });
}

/** The node of a component the sides do not agree on (`SidesView.components`: its name, null for the session's own
 * entries): the one of that name the two sides have, else any of that name; null: the graph has none. */
export function nodeOf(compared: Pick<Compared, "nodes">, component: string | null, pair: Pair): string | null {
  const named = compared.nodes.filter((node) => (component === null ? node.kind === "settings" : node.kind !== "settings" && node.label === component));
  return (named.find((node) => pair.some((side) => node.sides.includes(side))) ?? named[0])?.id ?? null;
}

/** The component a node is, as `SidesView.components` names it (null: the session's own entries). */
export function componentOf(node: Pick<ComparedNode, "kind" | "label">): string | null {
  return node.kind === "settings" ? null : node.label;
}

/** The components every side has and all agree on. */
export function sameEverywhere(compared: Pick<Compared, "nodes" | "sides">): ComparedNode[] {
  return compared.nodes.filter((node) => node.sides.length === compared.sides.length && node.groups.length <= 1);
}

// -- the look ------------------------------------------------------------------------------------

/** Each kind of component: what it is called, one and many (many: its colour group in the legend), and its
 * colour: the session graph's for a step, a hook and a resource; the session's own settings a coral no arrow
 * and no category has; one whose kind is not known (its session could not be planned) a neutral, dashed. */
const KINDS: Record<string, KindStyle & { colour: string }> = {
  step: { name: ["step", "Steps"], shown: true, colour: KIND_NEON.step },
  hook: { name: ["hook", "Hooks"], shown: true, colour: KIND_NEON.hook },
  resource: { name: ["resource", "Resources"], shown: true, colour: KIND_NEON.resource },
  settings: { name: ["the session's own settings", "Session settings"], shown: true, colour: "#ff8a6b" },
  component: { name: ["component of a kind not known", "Kind not known"], shown: true, dashed: true, colour: "#8fa3c8" },
};

/** What a component is, one of them ("hook"). */
export function kindSays(kind: string): string {
  return KINDS[kind]?.name[0] ?? kind;
}

/** Each arrow, from its source: in words, and the same from its target. */
export const ARROW_SAYS: Record<ArrowKind, { out: string; in: string }> = {
  requires: { out: "needs", in: "needed by" },
  wraps: { out: "wraps", in: "wrapped by" },
  companion: { out: "brings along", in: "comes with" },
  reads: { out: "reads from", in: "read by" },
};

/** The relation of an arrow only one of the two sides has, as the graph names it. */
const onlyOne = (relation: string) => `${relation}:one`;

const RELATIONS: GraphStyle["relations"] = Object.fromEntries((Object.keys(ARROW_SAYS) as ArrowKind[]).flatMap((kind) => [
  [kind, { says: ARROW_SAYS[kind].out, colour: ARROW_NEON[kind] }],
  [onlyOne(kind), { says: `${ARROW_SAYS[kind].out}, only one has it`, colour: ARROW_NEON[kind], pattern: "dashed" as const }],
]));

/** A count beside a name, as the drawing writes it: circled, while there is such a letter. */
function circled(count: number): string {
  return count >= 1 && count <= 20 ? String.fromCodePoint(0x2460 + count - 1) : `(${count})`;
}

/** What is said of a component among the two sides, in a few words. */
export function pairSays(found: PairNode, labels: readonly string[]): string {
  if (found.where !== "both") return `only ${labels[found.where]} has it`;
  if (found.same) return "the same in both";
  return found.apart.length ? `${plural(found.apart.length, "setting")} differ${found.apart.length === 1 ? "s" : ""}` : "not the same in both";
}

export interface PairGraph {
  graph: Graph;
  style: GraphStyle;
  /** Every dot, with the glow round it: its own colour where the two sides do not agree on its settings; none
   * round the rest (`NetworkGraph`'s `spotlight`: nothing is dimmed, a glow says "differs"). */
  glows: ReadonlyMap<string, readonly string[]>;
  /** Each component drawn, by its node's id. */
  found: ReadonlyMap<string, PairNode>;
}

/** The two sides' components as a graph and its style; `labels` and `colours`: each side's name and colour, by
 * its place among the sides (a side's ring wears them). */
export function pairGraph(compared: Compared, differences: readonly Difference[], pair: Pair, labels: readonly string[],
  colours: readonly string[]): PairGraph {
  const found = new Map(pairNodes(compared, differences, pair).map((each) => [each.node.id, each]));
  const edges = compared.edges.flatMap((edge) => {
    const has = pair.filter((side, at) => edge.sides.includes(side) && pair.indexOf(side) === at);
    if (has.length === 0 || !found.has(edge.source) || !found.has(edge.target)) return [];
    const both = pair.every((side) => edge.sides.includes(side));
    return [{ source: edge.source, target: edge.target, relation: both ? edge.relation : onlyOne(edge.relation) }];
  });
  const graph: Graph = {
    kinds: [...compared.kinds],
    relations: compared.relations.flatMap((relation) => [relation, onlyOne(relation)]),
    nodes: [...found.values()].map(({ node }) => ({ id: node.id, kind: node.kind, label: node.label, data: null })),
    edges,
    problems: [],
  };
  const group = (kind: string) => KINDS[kind]?.name[1] ?? kind;
  const style: GraphStyle = {
    kinds: KINDS,
    relations: RELATIONS,
    colourings: { kind: (node) => group(node.kind) },
    colourOrders: { kind: Object.values(KINDS).map((kind) => kind.name[1]) },
    colours: { kind: Object.fromEntries(Object.values(KINDS).map((kind) => [kind.name[1], kind.colour])) },
    groupings: {
      side: (node) => {
        const where = found.get(node.id)?.where;
        return where === undefined || where === "both" ? []
          : [{ key: `side:${where}`, name: labels[where] ?? compared.sides[where] ?? "?", least: 1, colour: colours[where] }];
      },
    },
    ringNames: { side: "What only one has" },
    name: (node) => {
      const each = found.get(node.id);
      return each && each.where === "both" && !each.same && each.apart.length ? `${node.label} ${circled(each.apart.length)}` : node.label;
    },
    what: (node) => kindSays(node.kind),
    says: (node) => {
      const each = found.get(node.id);
      const component = each?.node.component;
      return [node.label, `${kindSays(node.kind)}${component ? ` · ${component}` : ""}`, ...(each ? [pairSays(each, labels)] : [])];
    },
    wrong: () => false,
    namesAtFirst: true,
  };
  const glows = new Map([...found.values()].map(({ node, where, same }) => [node.id,
    where === "both" && !same ? [KINDS[node.kind]?.colour ?? KINDS.component!.colour] : []]));
  return { graph, style, glows, found };
}

/** An arrow of a component among the two sides: which (`relation`), whether it goes out from the component, the
 * component at its other end, the sides of the two that have it, and (of a reading) the keys read. */
export interface Joined {
  relation: ArrowKind;
  out: boolean;
  other: ComparedNode;
  sides: number[];
  asked: string[];
}

/** The arrows of the component `id` among the two sides, in the answer's order. */
export function joinedTo(compared: Pick<Compared, "nodes" | "edges">, id: string, pair: Pair): Joined[] {
  const byId = new Map(compared.nodes.map((node) => [node.id, node]));
  return compared.edges.flatMap((edge): Joined[] => {
    const out = edge.source === id;
    if (!out && edge.target !== id) return [];
    const other = byId.get(out ? edge.target : edge.source);
    const sides = [...new Set(pair)].filter((side) => edge.sides.includes(side));
    if (!other || sides.length === 0 || !(edge.relation in ARROW_SAYS)) return [];
    return [{ relation: edge.relation as ArrowKind, out, other, sides, asked: [...edge.asked] }];
  });
}
