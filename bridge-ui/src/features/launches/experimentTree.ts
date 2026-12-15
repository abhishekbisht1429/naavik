/** Runs as a tree: a level per thing they differ in (on a launch: a job, a
 * recipe, then each setting the sweep varies; fewest values first, seeds
 * last, or in an order asked), each node a value of its level, the leaves
 * the runs. Laid out left to right: a column per depth, a row per leaf
 * shown (a run, or a collapsed node standing for its runs), each parent at
 * the middle of its children's rows. Each run's checkpoints are placed on
 * one axis: share of training when the runs' lengths differ, training
 * iteration otherwise. Made from a launch's checkpoint listing
 * (`runsOfListing`) or from any runs (`TreeRuns`). Pure: drawn by
 * `ExperimentTree`. */

import type { TreeRunProgress } from "./runProgress";
import { settingLabels } from "./resultsTable";
import type { Listed } from "./checkpointSelection";
import { valueText } from "../missions/draft";

type Listing = Listed["experiments"][number];

/** The settings that are seeds (the core's default seed keys, `reporting/summary.py`): their level comes last. */
export const SEED_SETTINGS = ["session_config.rng_seed"];

const JOB = "job";
const RECIPE = "recipe";
const NOT_SET = "not set";

/** A checkpoint of a run, where the tree places it. */
export interface TreeCheckpoint {
  iteration: number | null;
  /** Its run's length as the checkpoint recorded it (null: not recorded). */
  total_iterations: number | null;
  created_at?: string | null;
  path?: string;
}

/** A run of a tree: its key (on a launch's tree, its experiment's name), its value of each level (absent:
 * not set), and its checkpoints. */
export interface TreeRun {
  run: string;
  values: ReadonlyMap<string, unknown>;
  checkpoints: readonly TreeCheckpoint[];
  /** How far it is while its launch runs (undefined: not shown, as on a launch's results). */
  progress?: TreeRunProgress;
}

/** What a tree is made of. */
export interface TreeRuns {
  /** What the root stands for (a launch). */
  name: string;
  runs: readonly TreeRun[];
  /** Each level's short name, for headings and node names ("lr"). */
  names: ReadonlyMap<string, string>;
  /** The levels that are seeds: split by last unless asked otherwise. */
  seeds: ReadonlySet<string>;
  /** What the tree's state (open branches, order of levels, zoom) is kept under: one per set of runs. */
  keptAs: string;
  /** Levels split by first unless the levels are put in another order (none: fewest values first). */
  firstLevels?: readonly string[];
  /** Levels split by last, after the seeds, unless the levels are put in another order (what a run was
   * analysed with, under the run's own settings). */
  lastLevels?: ReadonlySet<string>;
}

export interface TreeNode {
  /** Unique in the tree: the path of `level=value` from the root. */
  id: string;
  /** What its level is (a setting, "job", "recipe"); null for the root and for a leaf of its own. */
  level: string | null;
  /** Its value of its level, as said ("0.1"); the tree's name for the root; a run's key for a leaf of its own. */
  label: string;
  depth: number;
  children: TreeNode[];
  /** Every run under it (keys), in the order of the tree. */
  runs: string[];
  /** A leaf's run; null for a node with children. */
  run: string | null;
}

/** The short name of each setting of a listing (`optimizer:optimizer.kwargs.lr` -> `lr`; a seed is "seed"). */
export function levelNames(listed: Listed): Map<string, string> {
  const names = [...new Set(listed.experiments.flatMap((item) => item.settings.map((entry) => entry.label)))];
  const labels = settingLabels(names.map((name) => ({ name, of: "training", values: [], seed: SEED_SETTINGS.includes(name) })));
  return new Map([[JOB, JOB], [RECIPE, RECIPE], ...labels]);
}

/** An experiment's job and recipe as levels, from its name (`job/recipe/number`; none for another form). */
export function experimentLevels(experiment: string): [string, unknown][] {
  const parts = experiment.split("/");
  return parts.length >= 3 ? [[JOB, parts[0]], [RECIPE, parts[1]]] : [];
}

/** A launch's checkpoint listing as runs: each experiment, its job and recipe (from its name) and the
 * settings it varies as levels. Kept as the launch's (its page and its analyses' results share the tree's state). */
export function runsOfListing(listed: Listed): TreeRuns {
  const runs = listed.experiments.map((item: Listing): TreeRun => {
    const values = new Map<string, unknown>(experimentLevels(item.experiment));
    // Its value of every setting the launch's experiments vary, as the core names the setting (what it fixed too,
    // as its plan says: none in an earlier plan).
    for (const entry of item.settings) values.set(entry.label, entry.value);
    return { run: item.experiment, values, checkpoints: item.checkpoints };
  });
  return { name: listed.mission, runs, names: levelNames(listed), seeds: new Set(SEED_SETTINGS), keptAs: listed.mission };
}

/** What a node is called: "lr 0.01" (its level's short name and its value); the tree's name for the root; a
 * run's key for a leaf of its own. */
export function nodeName(node: TreeNode, names: ReadonlyMap<string, string>): string {
  if (node.depth === 0 || node.level === null) return node.label;
  return `${names.get(node.level) ?? node.level} ${node.label}`;
}

const said = (value: unknown) => (value === undefined ? NOT_SET : valueText(value));

/** Values in order: numbers by size, then text naturally; "not set" last. */
function ordered(values: unknown[]): unknown[] {
  return [...values].sort((a, b) => {
    if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? 1 : -1;
    if (typeof a === "number" && typeof b === "number") return a - b;
    return said(a).localeCompare(said(b), undefined, { numeric: true });
  });
}

/** How many values each level has over every run of the tree. */
function valueCounts(runs: readonly TreeRun[]): Map<string, number> {
  const levels = new Set(runs.flatMap((run) => [...run.values.keys()]));
  return new Map([...levels].map((level) => [level, new Set(runs.map((run) => said(run.values.get(level)))).size]));
}

/** The level `runs` are split by next: of the levels the tree's runs differ in (`counts`), one some of them have
 * a value of (a branch whose runs share one value is split into that one: every run has a place in every column
 * it has a value of); the first of `order`, else a job, a recipe, then the level with the fewest values over the
 * tree (seeds, then `last`, last): the same order in every branch. Null: none left. */
function nextLevel(runs: readonly TreeRun[], used: Set<string>, order: string[], seeds: ReadonlySet<string>,
  last: ReadonlySet<string>, counts: ReadonlyMap<string, number>): string | null {
  const candidates = [...counts].filter(([level, count]) => count > 1 && !used.has(level)
    && runs.some((run) => run.values.has(level))).map(([level]) => level);
  if (candidates.length === 0) return null;
  const preferred = order.find((level) => candidates.includes(level));
  if (preferred) return preferred;
  for (const level of [JOB, RECIPE]) if (candidates.includes(level)) return level;
  const rank = (level: string) => (last.has(level) ? 2 : seeds.has(level) ? 1 : 0);
  return [...candidates].sort((a, b) => rank(a) - rank(b) || counts.get(a)! - counts.get(b)!)[0]!;
}

/** The tree of `made`'s runs; `asked`: levels to split by first, in this order, where the runs under a node
 * differ in them (none: its `firstLevels`). */
export function experimentTree(made: TreeRuns, asked: string[] = []): TreeNode {
  const order = asked.length ? asked : [...(made.firstLevels ?? [])];
  const counts = valueCounts(made.runs);
  const build = (runs: readonly TreeRun[], used: Set<string>, id: string, level: string | null, label: string, depth: number): TreeNode => {
    const next = runs.length > 1 || depth > 0 ? nextLevel(runs, used, order, made.seeds, made.lastLevels ?? new Set(), counts) : null;
    let children: TreeNode[];
    if (runs.length === 1 && depth > 0 && next === null) {
      return { id, level, label, depth, children: [], runs: [runs[0]!.run], run: runs[0]!.run };
    }
    if (next === null) {
      // Nothing more tells them apart: each is a leaf of its own, named.
      children = runs.map((run) => ({
        id: `${id}\u0000${run.run}`, level: null, label: run.run, depth: depth + 1, children: [], runs: [run.run], run: run.run,
      }));
    } else {
      const groups = new Map<string, { value: unknown; runs: TreeRun[] }>();
      for (const run of runs) {
        const value = run.values.get(next);
        const key = said(value);
        if (!groups.has(key)) groups.set(key, { value, runs: [] });
        groups.get(key)!.runs.push(run);
      }
      const values = ordered([...groups.values()].map((group) => group.value));
      const deeper = new Set([...used, next]);
      children = values.map((value) => {
        const group = groups.get(said(value))!;
        return build(group.runs, deeper, `${id}\u0000${next}=${said(value)}`, next, said(value), depth + 1);
      });
    }
    return { id, level, label, depth, children, runs: children.flatMap((child) => child.runs), run: null };
  };
  return build(made.runs, new Set(), "", null, made.name, 0);
}

/** The order of the levels after `level` is moved to place `to` among `levels` (the levels shown, in their
 * order): what `experimentTree` takes as `order`. */
export function movedLevel(levels: readonly string[], level: string, to: number): string[] {
  const rest = levels.filter((each) => each !== level);
  const at = Math.max(0, Math.min(rest.length, to));
  return [...rest.slice(0, at), level, ...rest.slice(at)];
}

/** A node told apart from its levels' order: the values on its path, in any order. */
const valuesOf = (id: string) => id.split("\u0000").filter(Boolean).sort().join("\u0000");

/** What is open in `next`, the tree again with its levels in another order: each node whose path has the
 * values of a node open in `before` (lr 0.1 under wd 0 is wd 0 under lr 0.1); the first-open rule when
 * branches were open but none is any more (all closed stays all closed). */
export function reopened(before: TreeNode, expanded: ReadonlySet<string>, next: TreeNode): Set<string> {
  const wasOpen = new Set([...expanded].filter((id) => nodeOf(before, id) !== null).map(valuesOf));
  const open = new Set<string>();
  const walk = (node: TreeNode) => {
    if (node.children.length === 0) return;
    if (node.depth === 0 || wasOpen.has(valuesOf(node.id))) open.add(node.id);
    node.children.forEach(walk);
  };
  walk(next);
  return open.size > 1 || wasOpen.size <= 1 ? open : firstExpanded(next);
}

/** A launch of at most this many runs opens with every branch open (they fit in view). */
export const OPEN_WHOLE_UP_TO = 16;

/** The ids of the nodes open when the tree is first shown: every one for a small launch; else the root and
 * its first branch at every level down to its runs (some runs' checkpoints in view, the rest closed), the first
 * of those not `shut` (kept closed) where there is one. */
export function firstExpanded(root: TreeNode, shut: (node: TreeNode) => boolean = () => false): Set<string> {
  if (root.runs.length <= OPEN_WHOLE_UP_TO) return allExpanded(root);
  const open = new Set<string>();
  for (let node: TreeNode | undefined = root; node && node.children.length > 0;
    node = node.children.find((child) => !shut(child)) ?? node.children[0]) open.add(node.id);
  return open;
}

/** Only the root open: "Collapse all". */
export function collapsed(root: TreeNode): Set<string> {
  return new Set([root.id]);
}

/** Every node with children, open: "Expand all". */
export function allExpanded(root: TreeNode): Set<string> {
  const ids = new Set<string>();
  const walk = (node: TreeNode) => {
    if (node.children.length === 0) return;
    ids.add(node.id);
    node.children.forEach(walk);
  };
  walk(root);
  return ids;
}

export interface Placed {
  node: TreeNode;
  /** Its row (a fraction for a parent: the middle of its children's rows). */
  y: number;
  /** The rows its shown descendants span [first, last] (its own row for a row). */
  span: [number, number];
}

export interface TreeLayout {
  /** Each shown node, parents before their children. */
  nodes: Placed[];
  /** The rows, top down: a leaf, or a collapsed node standing for its runs. */
  rows: TreeNode[];
  /** How many depths are shown (columns of the tree). */
  depth: number;
  /** Each shown depth's level name, when every node shown there has the same level (null: they differ). */
  levels: (string | null)[];
}

/** The tree laid out with `expanded` nodes open: a row per leaf or collapsed node, parents centred on
 * their children. */
export function treeLayout(root: TreeNode, expanded: ReadonlySet<string>): TreeLayout {
  const nodes: Placed[] = [];
  const rows: TreeNode[] = [];
  let depth = 0;
  const levels = new Map<number, Set<string | null>>();
  const place = (node: TreeNode): Placed => {
    depth = Math.max(depth, node.depth);
    if (node.depth > 0) levels.set(node.depth, (levels.get(node.depth) ?? new Set()).add(node.level));
    const at = nodes.length;
    nodes.push(undefined as unknown as Placed);
    let placed: Placed;
    if (node.children.length === 0 || !expanded.has(node.id)) {
      rows.push(node);
      placed = { node, y: rows.length - 1, span: [rows.length - 1, rows.length - 1] };
    } else {
      const children = node.children.map(place);
      const first = children[0]!;
      const last = children.at(-1)!;
      placed = { node, y: (first.y + last.y) / 2, span: [first.span[0], last.span[1]] };
    }
    nodes[at] = placed;
    return placed;
  };
  place(root);
  const shownLevels = Array.from({ length: depth + 1 }, (_, at) => {
    if (at === 0) return null;
    const seen = levels.get(at);
    return seen && seen.size === 1 ? [...seen][0]! : null;
  });
  return { nodes, rows, depth, levels: shownLevels };
}

/** Where a node's label is drawn so it stays in view: its row, moved inside the shown part of its span
 * (rows [top, bottom]) when its row is scrolled away but some of its children are not. */
export function labelRow(placed: Placed, top: number, bottom: number): number {
  const [first, last] = placed.span;
  if (last < top || first > bottom) return placed.y;
  return Math.min(Math.max(placed.y, Math.max(first, top)), Math.min(last, bottom));
}

/** The axis the checkpoints are placed on: share of training (0..1) or training iteration. */
export type AxisKind = "share" | "iteration";

export interface Axis {
  kind: AxisKind;
  /** Where a run's checkpoint at `iteration` is placed; null: it cannot be (no iteration). */
  x: (run: string, iteration: number | null) => number | null;
  /** The axis's extent. */
  low: number;
  high: number;
  /** The runs whose length is not recorded: on share, their last checkpoint stands for the end. */
  unknownLength: string[];
}

/** Each run's length: the total iterations its checkpoints or its progress record (null: none does). */
function lengths(made: TreeRuns): Map<string, number | null> {
  return new Map(made.runs.map((item) => {
    const totals = [...item.checkpoints.map((checkpoint) => checkpoint.total_iterations), item.progress?.total ?? null]
      .filter((total): total is number => total !== null && total > 0);
    return [item.run, totals.length ? Math.max(...totals) : null];
  }));
}

/** The furthest iteration a run reached: its last checkpoint's, or where its progress is. */
function reached(item: TreeRun): number {
  return Math.max(0, item.progress?.iteration ?? 0, ...item.checkpoints.map((checkpoint) => checkpoint.iteration ?? 0));
}

/** The axis opened on: share of training when the runs' recorded lengths differ, training iteration when
 * they are the same or none is recorded. */
export function defaultAxis(made: TreeRuns): AxisKind {
  return new Set([...lengths(made).values()].filter((length) => length !== null)).size > 1 ? "share" : "iteration";
}

export function checkpointAxis(made: TreeRuns, kind: AxisKind): Axis {
  const length = lengths(made);
  const last = new Map(made.runs.map((item) => [item.run, reached(item)]));
  const unknownLength = made.runs.filter((item) => length.get(item.run) === null).map((item) => item.run);
  if (kind === "share") {
    return {
      kind, low: 0, high: 1, unknownLength,
      x: (run, iteration) => {
        if (iteration === null) return null;
        const end = length.get(run) ?? last.get(run) ?? 0;
        return end > 0 ? Math.min(1, iteration / end) : 0;
      },
    };
  }
  const high = Math.max(1, ...made.runs.map((item) => Math.max(length.get(item.run) ?? 0, last.get(item.run) ?? 0)));
  return { kind, low: 0, high, unknownLength, x: (_, iteration) => iteration };
}

/** How many of `runs` have a checkpoint in each of `bins` equal parts of `range` (the whole axis by
 * default): a collapsed node's strip. Only the checkpoints `counted` are (all by default; the picked
 * ones, for where a branch's picks are). */
export function strip(made: TreeRuns, runs: string[], axis: Axis, bins: number, range: [number, number] = [axis.low, axis.high],
  counted: (run: string, iteration: number | null) => boolean = () => true): number[] {
  const counts = new Array<number>(bins).fill(0);
  const wanted = new Set(runs);
  const [low, high] = range;
  for (const item of made.runs) {
    if (!wanted.has(item.run)) continue;
    const seen = new Set<number>();
    for (const checkpoint of item.checkpoints) {
      if (!counted(item.run, checkpoint.iteration)) continue;
      const x = axis.x(item.run, checkpoint.iteration);
      if (x === null || x < low || x > high) continue;
      seen.add(Math.min(bins - 1, Math.max(0, Math.floor(((x - low) / (high - low || 1)) * bins))));
    }
    // Checkpoints a few bins apart cover the bins between them: a strip shows gaps in training, not in binning.
    const marked = [...seen].sort((a, b) => a - b);
    for (let at = 1; at < marked.length; at++) {
      if (marked[at]! - marked[at - 1]! <= STRIP_JOIN) for (let bin = marked[at - 1]! + 1; bin < marked[at]!; bin++) seen.add(bin);
    }
    for (const bin of seen) counts[bin] = (counts[bin] ?? 0) + 1;
  }
  return counts;
}

/** Bins at most this far apart, both with a checkpoint of a run, count the run in the bins between them too. */
const STRIP_JOIN = 3;

/** About `count` round values from `low` to `high` for an axis's ticks (steps of 1, 2, 2.5 or 5 x 10^k). */
export function niceTicks(low: number, high: number, count: number): number[] {
  if (!(high > low)) return [low];
  const raw = (high - low) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((multiple) => multiple * power).find((candidate) => candidate >= raw * (1 - 1e-9))!;
  const ticks: number[] = [];
  for (let at = Math.ceil(low / step - 1e-9) * step; at <= high + step * 1e-9; at += step) ticks.push(Number(at.toPrecision(12)));
  return ticks;
}

/** A place on the axis, short: 25%; 12k, 1.5M iterations. */
export function axisText(kind: AxisKind, at: number): string {
  if (kind === "share") return `${Number((at * 100).toPrecision(3))}%`;
  const abs = Math.abs(at);
  if (abs >= 1e6) return `${Number((at / 1e6).toPrecision(3))}M`;
  if (abs >= 1e4) return `${Number((at / 1e3).toPrecision(3))}k`;
  return String(at);
}

/** Each node's parent (the root has none). */
export function parents(root: TreeNode): Map<string, TreeNode> {
  const found = new Map<string, TreeNode>();
  const walk = (node: TreeNode) => node.children.forEach((child) => {
    found.set(child.id, node);
    walk(child);
  });
  walk(root);
  return found;
}

/** The node with `id`, or null. */
export function nodeOf(root: TreeNode, id: string): TreeNode | null {
  if (root.id === id) return root;
  for (const child of root.children) {
    if (id === child.id || id.startsWith(`${child.id}\u0000`)) return nodeOf(child, id);
  }
  return null;
}
