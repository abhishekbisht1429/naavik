/** The mission files compared, as a tree (`ui/tree`) with a column per kind of thing a mission file says: its jobs,
 * their recipes, then the settings (a line each, with every side's value of it: a key by its whole path under its
 * job or recipe, "base.config_file"; a setting a recipe changes or varies by that word). A column holds one kind
 * only: a setting of the mission itself stands in the settings' column, past the jobs' and the recipes'. What every
 * side says alike is folded: a job or recipe nothing differs in is closed, and the things of one kind alike under
 * an open branch stand behind one node, until it is clicked. Pure. */

import type { TreeNode } from "../../../ui/tree/layout";
import { linedUp, type PlanLine, type PlanRow } from "./plans";

/** Whether the sides `planned` (those with a plan) say `line` differently: more than one group of them, or one of
 * them saying nothing of it. */
export function lineDiffers(line: PlanLine, planned: readonly number[]): boolean {
  const said = planned.filter((side) => line.values[side]?.present);
  return said.length !== planned.length ? said.length > 0 : line.groups.filter((group) => group.some((side) => planned.includes(side))).length > 1;
}

/** The kinds of thing a mission file says, in the order of their columns. */
export type PlanKind = "job" | "recipe" | "setting";
const KINDS: readonly PlanKind[] = ["job", "recipe", "setting"];
const kindOf = (row: PlanRow): PlanKind => (row.word === "job" || row.word === "recipe" ? row.word : "setting");

/** What a node of the tree stands for: a row of the plans (`differing` of its `lines` are said differently), or
 * the `count` things of one kind alike under one branch (`alike` lines in all): folded behind it, or `open`, listed
 * over it. */
export type PlanNodeOf = { kind: PlanKind; row: PlanRow; lines: number; differing: number }
  | { kind: PlanKind; alike: number; count: number; open: boolean };

export interface PlanTree {
  root: TreeNode;
  /** The nodes open, for `treeLayout`. */
  expanded: Set<string>;
  of: ReadonlyMap<string, PlanNodeOf>;
  /** What stands in each column, by depth ("" for the root's): one kind each. */
  columns: string[];
  /** The lines in all, and those said differently. */
  lines: number;
  differing: number;
}

const ROOT = "plans";

/** A node to be: a job or a recipe, or a line of settings, called by its path under the job or recipe it is of. */
interface Entry { row: PlanRow; kind: PlanKind; label: string }

/** The tree of `lines` for the sides `planned` (the first two: the rows are named as those two line up), named
 * `name`. `opened`: the nodes clicked, by id (true: open). */
export function planTree(lines: readonly PlanLine[], planned: readonly number[], name: string, opened: ReadonlyMap<string, boolean> = new Map()): PlanTree {
  const rows = linedUp(lines, planned[0] ?? 0, planned[1] ?? planned[0] ?? 0);
  const of = new Map<string, PlanNodeOf>();
  const expanded = new Set<string>([ROOT]);
  const counted = (row: PlanRow): { lines: number; differing: number } => {
    const under = row.children.map(counted);
    return {
      lines: (row.line ? 1 : 0) + under.reduce((sum, each) => sum + each.lines, 0),
      differing: (row.line && lineDiffers(row.line, planned) ? 1 : 0) + under.reduce((sum, each) => sum + each.differing, 0),
    };
  };
  // What is directly under a job, a recipe or the mission: its jobs or recipes, and every line of settings in it,
  // the keys it is nested in said in its name (they are no nodes: a column is of one kind).
  const entries = (children: readonly PlanRow[], within = ""): Entry[] => children.flatMap((row): Entry[] => {
    const kind = kindOf(row);
    if (kind !== "setting") return [{ row, kind, label: `${row.word} ${row.name}` }];
    const label = within ? `${within}.${row.name}` : row.word ? `${row.word} ${row.name}` : row.name;
    return [...(row.line || row.children.length === 0 ? [{ row, kind, label }] : []), ...entries(row.children, label)];
  });
  const countOf = ({ row, kind }: Entry) => (kind === "setting"
    ? { lines: row.line ? 1 : 0, differing: row.line && lineDiffers(row.line, planned) ? 1 : 0 } : counted(row));
  // A column per kind the files have anything of, in the kinds' order.
  const has = new Set<PlanKind>();
  const seen = (children: readonly PlanRow[]) => children.forEach((row) => { has.add(kindOf(row)); seen(row.children); });
  seen(rows);
  const kinds = KINDS.filter((kind) => has.has(kind));
  // Its kind's column; one nested in its own kind (a job in a job) is a column on.
  const depthOf = (kind: PlanKind, parent: number) => Math.max(kinds.indexOf(kind) + 1, parent + 1);

  const build = (entry: Entry, parent: number): TreeNode => {
    const { row, kind, label } = entry;
    const count = countOf(entry);
    const depth = depthOf(kind, parent);
    of.set(row.key, { kind, row, ...count });
    const children = kind === "setting" ? [] : under(entries(row.children), row.key, depth);
    // Open where something differs under it, unless clicked shut; one alike all through opens only when clicked.
    if (children.length && (opened.get(row.key) ?? count.differing > 0)) expanded.add(row.key);
    return { id: row.key, level: kind, label, depth, children, runs: children.length ? children.flatMap((child) => child.runs) : [row.key], run: children.length ? null : row.key };
  };
  // What is under one branch: what something differs in, each its own; then, kind by kind, those alike behind one
  // node (clicked open: listed over it, each in its kind's column).
  const under = (all: readonly Entry[], parent: string, depth: number): TreeNode[] => {
    const differing = all.filter((entry) => countOf(entry).differing > 0);
    const alike = all.filter((entry) => countOf(entry).differing === 0);
    if (differing.length === 0) return alike.map((entry) => build(entry, depth));
    const nodes = differing.map((entry) => build(entry, depth));
    for (const kind of kinds) {
      const mine = alike.filter((entry) => entry.kind === kind);
      if (mine.length < 2) { nodes.push(...mine.map((entry) => build(entry, depth))); continue; }
      const id = `${parent}#alike:${kind}`;
      const open = opened.get(id) ?? false;
      of.set(id, { kind, alike: mine.reduce((sum, entry) => sum + countOf(entry).lines, 0), count: mine.length, open });
      if (open) nodes.push(...mine.map((entry) => build(entry, depth)));
      nodes.push({ id, level: kind, label: open ? `fold the ${mine.length} alike` : `${mine.length} ${kind}s alike`, depth: depthOf(kind, depth), children: [], runs: [id], run: id });
    }
    return nodes;
  };
  const children = under(entries(rows), ROOT, 0);
  const root: TreeNode = { id: ROOT, level: null, label: name, depth: 0, children, runs: children.flatMap((child) => child.runs), run: null };
  // What stands in each column: the kinds of the nodes there (one, but for a kind nested in itself).
  const columns: string[][] = [];
  const walk = (node: TreeNode) => {
    const kind = of.get(node.id)?.kind;
    if (kind && !(columns[node.depth] ??= []).includes(kind)) columns[node.depth]!.push(kind);
    node.children.forEach(walk);
  };
  walk(root);
  const all = rows.map(counted);
  return {
    root, expanded, of, columns: Array.from(columns, (found) => (found ?? []).join(" / ")),
    lines: all.reduce((sum, each) => sum + each.lines, 0), differing: all.reduce((sum, each) => sum + each.differing, 0),
  };
}
