/** Mission files compared as plans (`/comparisons/plans`: one line per thing any plan says, each side's value of
 * it, and the sides in groups that agree), as two trees lined up: the baseline's plan and that of the side in
 * focus, a row for everything either says, built from the lines' paths alone (mission files of different ages
 * name their keys differently). Pure. */

import type { Model } from "../../../api/models";
import { plural } from "../../missions/describe";
import { valueText } from "../overview/overview";

export type PlansCompared = Model<"PlansComparedView">;
export type PlanLine = Model<"PlanLineView">;
export type PlanValue = Model<"PlanValueView">;

/** What the named items under a well-known key are called, in the mission page's words (`JobTree`): the key
 * itself is no row, its items are, each called what it is. Any other key is a row, as written. */
const ITEMS: Record<string, string> = {
  jobs: "job", groups: "job", recipes: "recipe", experiments: "recipe", vary: "varies", overrides: "changes",
};

/** The keys that say their parent's own value (what a setting is changed to, or varied over): where one is all
 * its parent says, the two are one row. */
const OWN_VALUE: ReadonlySet<string> = new Set(["value", "values"]);

/** A row of the two trees: a thing a plan says (a job, a recipe, a setting, a key), with what is said under it. */
export interface PlanRow {
  /** Unique among all rows. */
  key: string;
  /** What it is, in a word ("job", "recipe"; null: a key as written, which `name` is). */
  word: string | null;
  name: string;
  /** Its own line (a value said here: a key's, or a setting's); null: it only holds what is under it. */
  line: PlanLine | null;
  children: PlanRow[];
  /** The lines in it (its own and those under it); of them, those the two shown say differently; and those the
   * two say alike that another side says differently. */
  lines: number;
  differing: number;
  elsewhere: number;
  /** Whether each of the two shown says anything of it: [the baseline, the side in focus]. */
  says: readonly [boolean, boolean];
}

interface Said { key: string; line: PlanLine | null; children: Said[] }

/** The lines as a tree by their paths, everything in the order first said. */
function saidTree(lines: readonly PlanLine[]): Said {
  const root: Said = { key: "", line: null, children: [] };
  for (const line of lines) {
    let at = root;
    for (const key of line.path) {
      let next = at.children.find((child) => child.key === key);
      if (!next) at.children.push(next = { key, line: null, children: [] });
      at = next;
    }
    at.line = line;
  }
  return root;
}

/** Whether sides `one` and `other` say a line alike (both in one of its groups; a side with no plan is in none). */
export function agree(line: PlanLine, one: number, other: number): boolean {
  return line.groups.some((group) => group.includes(one) && group.includes(other));
}

function rowsOf(node: Said, path: readonly string[], word: string | null, shown: readonly [number, number]): PlanRow[] {
  return node.children.flatMap((child): PlanRow[] => {
    const here = [...path, child.key];
    const items = word === null ? ITEMS[child.key] : undefined;
    if (items && !child.line && child.children.length) return rowsOf(child, here, items, shown);
    const [only] = child.children;
    const merged = !child.line && child.children.length === 1 && OWN_VALUE.has(only!.key) && !only!.children.length;
    const line = merged ? only!.line : child.line;
    const children = merged ? [] : rowsOf(child, here, null, shown);
    const alike = line ? agree(line, ...shown) : true;
    const sum = (of: (row: PlanRow) => number) => children.reduce((total, row) => total + of(row), 0);
    const says = (side: 0 | 1) => (line?.values[shown[side]]?.present ?? false) || children.some((row) => row.says[side]);
    return [{
      key: JSON.stringify(here), word, name: child.key, line, children,
      lines: (line ? 1 : 0) + sum((row) => row.lines),
      differing: (line && !alike ? 1 : 0) + sum((row) => row.differing),
      elsewhere: (line && alike && line.groups.length > 1 ? 1 : 0) + sum((row) => row.elsewhere),
      says: [says(0), says(1)],
    }];
  });
}

/** The plans of sides `baseline` and `focus` lined up: one tree of rows for what either says (and what only
 * another side says: a row neither of the two has anything in). A job, a recipe, a changed or varied setting is
 * a row called by its name; a setting's value is on its own row. */
export function linedUp(lines: readonly PlanLine[], baseline: number, focus: number): PlanRow[] {
  return rowsOf(saidTree(lines), [], null, [baseline, focus]);
}

/** Whether a row is open before it is clicked: where the two shown both say it and something in it differs
 * (among any sides). One only one of them says is folded: that says it. */
export function openAtFirst(row: PlanRow): boolean {
  return row.children.length > 0 && row.says[0] && row.says[1] && row.differing + row.elsewhere > 0;
}

/** The rows drawn, top to bottom, each with how deep it is: those under a folded row left out. `opened`: the
 * rows clicked, by key (true: open). */
export function rowsShown(rows: readonly PlanRow[], opened: ReadonlyMap<string, boolean>, depth = 0): { row: PlanRow; depth: number; open: boolean }[] {
  return rows.flatMap((row) => {
    const open = row.children.length > 0 && (opened.get(row.key) ?? openAtFirst(row));
    return [{ row, depth, open }, ...(open ? rowsShown(row.children, opened, depth + 1) : [])];
  });
}

/** A value as its items: a list's, each apart; anything else whole. */
export function itemsOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

const same = (one: unknown) => JSON.stringify(one);

/** Of the items of `value`, those `other` (a list too) does not have. */
export function itemsMore(value: unknown, other: unknown): unknown[] {
  if (!Array.isArray(value) || !Array.isArray(other)) return [];
  const has = new Set(other.map(same));
  return value.filter((item) => !has.has(same(item)));
}

/** How the side's value differs from the baseline's, where both say one: of two lists, the values the side has
 * more and those it has fewer, each named ("a value more: 3e-5"); of anything else, that it differs. */
export function differsSays(baseline: unknown, side: unknown): string {
  const counted = (items: unknown[], how: string) => (items.length
    ? [`${items.length === 1 ? "a value" : `${items.length} values`} ${how}: ${items.map((item) => valueText(item)).join(", ")}`] : []);
  const said = [...counted(itemsMore(side, baseline), "more"), ...counted(itemsMore(baseline, side), "fewer")];
  if (said.length) return said.join(" · ");
  return Array.isArray(baseline) && Array.isArray(side) && baseline.length === side.length ? "in another order" : "differs";
}

/** What is folded in a row, in a few words: how many lines, and how many of them differ. */
export function foldedSays(row: PlanRow): string {
  if (!row.says[0] || !row.says[1]) return plural(row.lines, "line");
  if (row.differing) return `${row.differing} of ${plural(row.lines, "line")} differ`;
  const alike = `${plural(row.lines, "line")} the same`;
  return row.elsewhere ? `${alike} in these two · ${row.elsewhere} differ among the other sides` : alike;
}

/** Who agrees on a line among all the sides with a plan, by their names: those of a group joined by "·", the
 * groups apart by "|" ("A | C · now"). */
export function agreeSays(line: PlanLine, labels: readonly string[]): string {
  return line.groups.map((group) => group.map((side) => labels[side] ?? "?").join(" · ")).join(" | ");
}

/** What a side's plan was read from: a mission file as written now, or the one a launch ran (null: it has none). */
export function sourceOf(read: string | null | undefined): { file: string } | { launch: string } | null {
  if (!read) return null;
  const at = read.indexOf(":");
  const [kind, rest] = [read.slice(0, at), read.slice(at + 1)];
  return kind === "launch" ? { launch: rest } : kind === "file" ? { file: rest } : null;
}

/** That side `index` has no plan and why, as the bridge says it (among its problems, after the side's name). */
export function noPlanSays(plans: Pick<PlansCompared, "sides" | "problems">, index: number): string {
  const named = `${plans.sides[index]}: `;
  return plans.problems.find((problem) => problem.startsWith(named))?.slice(named.length) ?? "no plan to compare";
}
