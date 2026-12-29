/** The results page's arranging of what the core presents of the analyses
 * of a training's checkpoints: each training run analysed with each
 * combination of the analysis's own settings (`RunAnalysis`: a leaf of the
 * page's tree of runs), named by the settings they differ in, shown or not
 * as the tree is ticked, ordered by settings or by a column's values, and
 * their cells turned into a table (a row each, a column per checkpoint).
 * Nothing here computes a value: every number is a cell's. */

import type { AnalysedRun, AnalysisCell, AnalysisSetting, AnalysisValues } from "../../api/analysis";
import { settingText, shortestNames, valueText } from "../../ui/format";
import { axisText } from "./experimentTree";

/** A training run's analyses with one combination of the analysis's own settings: a leaf of the page's
 * tree, a row of its numbers, a line of its charts. */
export interface RunAnalysis {
  /** Unique on the page: its experiment, and its analysis settings where the analyses differ in them. */
  key: string;
  run: AnalysedRun;
  /** The analysis's own settings (its own seed among them). */
  analysis: Record<string, unknown>;
  /** Its training run's settings and the analysis's own; a name both have is the training's (as the core says). */
  settings: Record<string, unknown>;
  /** The checkpoints it analysed. */
  checkpoints: number[];
  /** How many iterations its training run was resolved to (null: not recorded where it was analysed). */
  length: number | null;
}

/** The keys of the run analyses shown (ticked on the tree). */
export type Shown = ReadonlySet<string>;

const analysisKey = (launch: string, experiment: string, analysis: Record<string, unknown>) =>
  `${launch}\u0000${experiment}\u0000${Object.keys(analysis).sort().map((name) => `${name}=${settingText(analysis[name])}`).join("\u0000")}`;

/** Each run with each combination of the analysis's own settings it was analysed with (the run alone, when
 * the core does not say them). */
export function runAnalyses(runs: AnalysedRun[], settings: AnalysisSetting[]): RunAnalysis[] {
  const labels = settingLabels(settings);
  const varied = settings.filter((each) => each.of === "analysis" && each.values.length > 1);
  return runs.flatMap((run) => {
    const withs = run.analysed_with.length ? run.analysed_with : [{ settings: {}, checkpoints: run.checkpoints }];
    return withs.map((made) => {
      const said = varied.filter((each) => each.name in made.settings).map((each) => `${labels.get(each.name) ?? each.name}=${settingText(made.settings[each.name])}`);
      return {
        key: [run.experiment, ...said].join(" · "), run, analysis: { ...made.settings }, settings: { ...made.settings, ...run.settings },
        checkpoints: [...made.checkpoints], length: run.total_iterations,
      };
    });
  });
}

/** The first run analysis shown whose settings are a line's `values` (as `shownBy` matches them: a seed
 * group's, its first seed shown); null: none. */
export function analysisOfLine(analyses: RunAnalysis[], shown: Shown, values: Record<string, unknown>): RunAnalysis | null {
  return analyses.find((each) => shown.has(each.key) && isOf(each, values)) ?? null;
}

/** Whether a line's settings `values` are those of `analysis`: every value it has that the analysis has. */
function isOf(analysis: RunAnalysis, values: Record<string, unknown>): boolean {
  return Object.entries(values).every(([name, value]) => !(name in analysis.settings) || settingText(analysis.settings[name]) === settingText(value));
}

/** Each setting's short label: the last part of its name (`optimizer:optimizer.kwargs.lr` → `lr`), more of
 * it where two would read the same; a seed is "seed". */
export function settingLabels(settings: AnalysisSetting[]): Map<string, string> {
  const short = shortestNames(settings.map((each) => each.name));
  const seeds = settings.filter((each) => each.seed);
  return new Map(settings.map((each) => [each.name, each.seed && seeds.length === 1 ? "seed" : short.get(each.name)!]));
}

/** The training settings the runs differ in, their seeds last. */
export function runSettings(settings: AnalysisSetting[]): AnalysisSetting[] {
  const training = settings.filter((each) => each.of === "training");
  return [...training.filter((each) => !each.seed), ...training.filter((each) => each.seed)];
}

/** A run's name: its value of each setting the runs differ in (`lr=0.1 · seed 1`); "the run" where none differ. */
export function runName(values: Record<string, unknown>, varied: AnalysisSetting[], labels: Map<string, string>): string {
  const said = varied.filter((each) => each.name in values).map((each) => {
    const label = labels.get(each.name) ?? each.name;
    return label === "seed" ? `seed ${settingText(values[each.name])}` : `${label}=${settingText(values[each.name])}`;
  });
  return said.length ? said.join(" · ") : "the run";
}

/** `a` before `b` by their values of `settings`, in turn: numbers by size, anything else by its text. */
export function bySettings(settings: string[]): (a: Record<string, unknown>, b: Record<string, unknown>) => number {
  return (a, b) => {
    for (const name of settings) {
      const [x, y] = [a[name], b[name]];
      const order = typeof x === "number" && typeof y === "number" ? x - y : settingText(x).localeCompare(settingText(y), undefined, { numeric: true });
      if (order !== 0) return order;
    }
    return 0;
  };
}

/** One named axis of a quantity's entries, with its labels (as the core says them of a quantity). */
export interface EntryAxis {
  name: string;
  labels: string[];
}

/** The entries of a quantity whose entries lie along `axes` that are at `held` (an axis's name: its label; an
 * axis left out: every label of it), each as the core names it: its label along each axis in turn (`cls, 0`). */
export function entriesAt(axes: readonly EntryAxis[], held: Record<string, unknown>): string[] {
  const along = axes.map((axis) => (axis.name in held ? axis.labels.filter((label) => label === settingText(held[axis.name])) : axis.labels));
  return along.reduce<string[][]>((made, labels) => made.flatMap((parts) => labels.map((label) => [...parts, label])), [[]]).map((parts) => parts.join(", "));
}

/** A row's key: its run analysis's, and its entry where a run has a row per entry. */
export const rowKey = (analysis: string, entry: string | null): string => (entry === null ? analysis : `${analysis}\u0000${entry}`);

/** A row of the table: whose analyses, what it is called, and its cell at each column (null: not analysed there). */
export interface TableRow {
  /** Unique among the rows (`rowKey`). */
  key: string;
  /** The entry it is of, where a run has a row per entry (null: a row per run). */
  entry: string | null;
  analysis: RunAnalysis;
  name: string;
  cells: (AnalysisCell | null)[];
}

export interface ResultsTable {
  /** The places along training, least first, each a column: checkpoints' iterations, or shares of training. */
  columns: number[];
  /** What the columns are: `iteration` or `share` (of training). */
  along: string;
  rows: TableRow[];
  /** Per column, the rows whose value is the best shown there (none: no best asked). */
  best: Set<number>[];
}

export interface Arranged {
  /** Every run analysis (`runAnalyses`), and those shown. */
  analyses: RunAnalysis[];
  shown: Shown;
  settings: AnalysisSetting[];
  /** Ordered by these settings, or by a column's values (`column`: its index; highest first unless `ascending`). */
  order: { settings: string[] } | { column: number; ascending: boolean };
  /** Which way the best lies (null: none marked). */
  better: "higher" | "lower" | null;
  /** Only cells of this entry (left out: a single value). */
  entry?: string | null;
  /** A row per run and each of these entries, an entry's runs together and its best among them (left out: a
   * row per run). */
  entries?: readonly string[];
}

/** The settings rows or lines are named by: the training's that differ, and the analysis's own that differ
 * among those shown (`values`: each one's settings), the analysis's first. */
function namedBy(settings: AnalysisSetting[], values: Record<string, unknown>[]): AnalysisSetting[] {
  const own = settings.filter((each) => each.of === "analysis"
    && new Set(values.filter((value) => each.name in value).map((value) => settingText(value[each.name]))).size > 1);
  return [...own, ...runSettings(settings)];
}

/** `values` as a table: a row per run analysis shown (those with no cell here left out; a row per entry of
 * each, where `entries` are asked), a column per checkpoint any of them was analysed at, ordered as asked; ★ the
 * best value shown in each column (of each entry). */
export function resultsTable(values: AnalysisValues, arranged: Arranged): ResultsTable {
  const { analyses, shown, settings, order, better } = arranged;
  // A row per run (`null`), or per run and entry asked.
  const entries: readonly (string | null)[] = arranged.entries ?? [null];
  const perEntry = arranged.entries !== undefined;
  const byRow = new Map<string, Map<number, AnalysisCell>>();
  for (const cell of values.cells) {
    if (perEntry ? cell.entry === null || !arranged.entries!.includes(cell.entry) : arranged.entry !== undefined && cell.entry !== arranged.entry) continue;
    const key = rowKey(analysisKey(cell.launch, cell.experiment, cell.settings), perEntry ? cell.entry : null);
    byRow.set(key, (byRow.get(key) ?? new Map()).set(cell.at ?? cell.checkpoint, cell));
  }
  const cellsOf = (each: RunAnalysis, entry: string | null) => byRow.get(rowKey(analysisKey(each.run.launch, each.run.experiment, each.analysis), entry));
  const shownAnalyses = analyses.filter((each) => shown.has(each.key) && entries.some((entry) => cellsOf(each, entry) !== undefined));
  const named = namedBy(settings, shownAnalyses.map((each) => each.settings));
  const labels = settingLabels(settings);
  const columns = [...new Set(shownAnalyses.flatMap((each) => entries.flatMap((entry) => [...cellsOf(each, entry)?.keys() ?? []])))].sort((a, b) => a - b);
  // An entry's row of the only run shown is named by the entry alone.
  const nameOf = (each: RunAnalysis, entry: string | null) => {
    const run = runName(each.settings, named, labels);
    return entry === null ? run : shownAnalyses.length === 1 ? entry : `${entry} · ${run}`;
  };
  const rows: TableRow[] = entries.flatMap((entry) => shownAnalyses.flatMap((each) => {
    const of = cellsOf(each, entry);
    return of ? [{ key: rowKey(each.key, entry), entry, analysis: each, name: nameOf(each, entry), cells: columns.map((checkpoint) => of.get(checkpoint) ?? null) }] : [];
  }));
  // An entry's rows stay together, in the entries' order; within them, as asked.
  const entryAt = (row: TableRow) => entries.indexOf(row.entry);
  if ("settings" in order) {
    const compare = bySettings(order.settings);
    rows.sort((a, b) => entryAt(a) - entryAt(b) || compare(a.analysis.settings, b.analysis.settings));
  } else {
    const at = (row: TableRow) => row.cells[order.column]?.value ?? null;
    rows.sort((a, b) => {
      if (a.entry !== b.entry) return entryAt(a) - entryAt(b);
      const [x, y] = [at(a), at(b)];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;               // no value: last
      return order.ascending ? x - y : y - x;
    });
  }
  const best = columns.map((_, column) => {
    const found = new Set<number>();
    if (better === null) return found;
    for (const entry of entries) {
      const values = rows.map((row) => (row.entry === entry ? row.cells[column]?.value ?? null : null));
      const finite = values.filter((value): value is number => value !== null && Number.isFinite(value));
      if (finite.length === 0) continue;
      const top = better === "higher" ? Math.max(...finite) : Math.min(...finite);
      values.forEach((value, row) => { if (value === top) found.add(row); });
    }
    return found;
  });
  return { columns, along: values.along, rows, best };
}

/** A place along training as said: a share as a percent of training, an iteration as itself. */
export function placeText(along: string, at: number): string {
  return along === "share" ? axisText("share", at) : valueText(at);
}
