/** The mission files compared, as a tree (`ui/tree`): a branch per thing a plan says (a job, a recipe, a setting, a
 * key, by the plans' own rows: `linedUp`), a leaf per line, with each side's value of it. What every side says
 * alike is folded: a branch nothing differs in is closed, and the lines alike under an open branch stand together
 * behind one closed node, until they are opened. Pure. */

import type { TreeNode } from "../../../ui/tree/layout";
import { linedUp, type PlanLine, type PlanRow } from "./plans";

/** Whether the sides `planned` (those with a plan) say `line` differently: more than one group of them, or one of
 * them saying nothing of it. */
export function lineDiffers(line: PlanLine, planned: readonly number[]): boolean {
  const said = planned.filter((side) => line.values[side]?.present);
  return said.length !== planned.length ? said.length > 0 : line.groups.filter((group) => group.some((side) => planned.includes(side))).length > 1;
}

/** What a node of the tree stands for: a row of the plans (`differing` of its `lines` are said differently), or
 * the rows alike under one branch, kept together. */
export type PlanNodeOf = { row: PlanRow; lines: number; differing: number } | { alike: number };

export interface PlanTree {
  root: TreeNode;
  /** The nodes open, for `treeLayout`. */
  expanded: Set<string>;
  of: ReadonlyMap<string, PlanNodeOf>;
  /** The lines in all, and those said differently. */
  lines: number;
  differing: number;
}

const ROOT = "plans";

/** What a plain key of a mission file is called over its column. */
const KEY = "key";

/** What stands in each column of the tree as drawn (`shown`: its nodes), by depth: the words of the rows there
 * ("job", "recipe", "varies", "changes"), then "key" for the keys as written; a column of both says both. */
export function columnNames(tree: Pick<PlanTree, "of">, shown: readonly TreeNode[]): string[] {
  const found: string[][] = [];
  for (const node of shown) {
    const of = tree.of.get(node.id);
    if (!of || !("row" in of)) continue;
    const word = of.row.word ?? KEY;
    const at = found[node.depth] ?? (found[node.depth] = []);
    if (!at.includes(word)) at.push(word);
  }
  return Array.from(found, (words) => (words ? [...words.filter((word) => word !== KEY), ...words.filter((word) => word === KEY)].join(" / ") : ""));
}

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
  const said = (row: PlanRow) => (row.word ? `${row.word} ${row.name}` : row.name);
  const build = (row: PlanRow, depth: number): TreeNode => {
    const count = counted(row);
    of.set(row.key, { row, ...count });
    const children = under(row.children, row.key, depth + 1);
    // Open where something differs under it, unless clicked shut; one alike all through opens only when clicked.
    if (children.length && (opened.get(row.key) ?? count.differing > 0)) expanded.add(row.key);
    return { id: row.key, level: "line", label: said(row), depth, children, runs: children.length ? children.flatMap((child) => child.runs) : [row.key], run: children.length ? null : row.key };
  };
  // The rows under one branch: those something differs in, each its own; those alike, together behind one node.
  const under = (children: readonly PlanRow[], parent: string, depth: number): TreeNode[] => {
    const differing = children.filter((row) => counted(row).differing > 0);
    const alike = children.filter((row) => counted(row).differing === 0);
    const nodes = differing.map((row) => build(row, depth));
    if (alike.length === 0) return nodes;
    if (differing.length === 0 || alike.length === 1) return [...nodes, ...alike.map((row) => build(row, depth))];
    const id = `${parent}#alike`;
    const held = alike.map((row) => build(row, depth + 1));
    const count = alike.reduce((sum, row) => sum + counted(row).lines, 0);
    of.set(id, { alike: count });
    if (opened.get(id)) expanded.add(id);
    return [...nodes, { id, level: "line", label: `${count} alike`, depth, children: held, runs: held.flatMap((child) => child.runs), run: null }];
  };
  const children = under(rows, ROOT, 1);
  const all = rows.map(counted);
  return {
    root: { id: ROOT, level: null, label: name, depth: 0, children, runs: children.flatMap((child) => child.runs), run: null },
    expanded, of,
    lines: all.reduce((sum, each) => sum + each.lines, 0), differing: all.reduce((sum, each) => sum + each.differing, 0),
  };
}
