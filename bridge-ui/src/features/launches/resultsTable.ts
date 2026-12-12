/** The results page's arranging of what the core presents of the analyses
 * of a training's checkpoints: each training run analysed with each
 * combination of the analysis's own settings (`RunAnalysis`: a leaf of the
 * page's tree of runs), named by the settings they differ in, shown or not
 * as the tree is ticked, ordered by settings or by a column's values, and
 * their cells turned into a table (a row each, a column per checkpoint) or
 * into lines (one each). Nothing here computes a value: every number is a
 * cell's. */

import type { AnalysedRun, AnalysisCell, AnalysisSetting, AnalysisValues } from "../../api/analysis";
import type { Across } from "../../api/presentation";
import { settingText, valueText } from "../../ui/format";
import { axisText, type TreeRuns } from "./experimentTree";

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

/** An analysis setting's level on the tree: apart from a training setting of the same name. */
const analysisLevel = (name: string) => `analysis\u0000${name}`;

/** The run analyses as the page's tree: the analysis's own settings first (which analysis), then the
 * training's (which runs); seeds of both last unless moved. */
export function resultsTree(analyses: RunAnalysis[], settings: AnalysisSetting[], name: string, keptAs: string): TreeRuns {
  const labels = settingLabels(settings);
  const own = settings.filter((each) => each.of === "analysis");
  const training = settings.filter((each) => each.of === "training");
  const names = new Map<string, string>([
    ...training.map((each): [string, string] => [each.name, labels.get(each.name) ?? each.name]),
    ...own.map((each): [string, string] => [analysisLevel(each.name), `analysis: ${labels.get(each.name) ?? each.name}`]),
  ]);
  const seeds = new Set([...training.filter((each) => each.seed).map((each) => each.name), ...own.filter((each) => each.seed).map((each) => analysisLevel(each.name))]);
  const runs = analyses.map((each) => ({
    run: each.key,
    values: new Map<string, unknown>([
      ...training.filter((setting) => setting.name in each.run.settings).map((setting): [string, unknown] => [setting.name, each.run.settings[setting.name]]),
      ...own.filter((setting) => setting.name in each.analysis).map((setting): [string, unknown] => [analysisLevel(setting.name), each.analysis[setting.name]]),
    ]),
    checkpoints: each.checkpoints.map((iteration) => ({ iteration, total_iterations: each.length })),
  }));
  const firstLevels = own.filter((each) => !each.seed && each.values.length > 1).map((each) => analysisLevel(each.name));
  return { name, runs, names, seeds, keptAs, firstLevels };
}

/** The run analyses shown when the page opens: each analysed with the first value of every setting of the
 * analysis's own that differs (one analysis), every training run. */
export function firstShown(analyses: RunAnalysis[], settings: AnalysisSetting[]): Set<string> {
  const own = settings.filter((each) => each.of === "analysis" && each.values.length > 1);
  return new Set(analyses.filter((each) => own.every((setting) => !(setting.name in each.analysis)
    || settingText(each.analysis[setting.name]) === settingText(setting.values[0]))).map((each) => each.key));
}

/** Whether settings `values` (a line's) are those of a run analysis shown: every value it has is that
 * analysis's (a seed group has no seed: any of its seeds shown shows it). */
export function shownBy(analyses: RunAnalysis[], shown: Shown): (values: Record<string, unknown>) => boolean {
  const ticked = analyses.filter((each) => shown.has(each.key));
  return (values) => ticked.some((each) => Object.entries(values).every(([name, value]) => !(name in each.settings)
    || settingText(each.settings[name]) === settingText(value)));
}

/** Each setting's short label: the last part of its name (`optimizer:optimizer.kwargs.lr` → `lr`), more of
 * it where two would read the same; a seed is "seed". */
export function settingLabels(settings: AnalysisSetting[]): Map<string, string> {
  const parts = (name: string) => name.split(/[.:]/).filter(Boolean);
  const labels = new Map<string, string>();
  const seeds = settings.filter((each) => each.seed);
  for (const each of settings) {
    if (each.seed && seeds.length === 1) {
      labels.set(each.name, "seed");
      continue;
    }
    const own = parts(each.name);
    let taken = 1;
    const clashes = () => settings.some((other) => other.name !== each.name && parts(other.name).slice(-taken).join(".") === own.slice(-taken).join("."));
    while (taken < own.length && clashes()) taken += 1;
    labels.set(each.name, own.slice(-taken).join("."));
  }
  return labels;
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

/** A row of the table: whose analyses, what it is called, and its cell at each column (null: not analysed there). */
export interface TableRow {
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
}

/** The settings rows or lines are named by: the training's that differ, and the analysis's own that differ
 * among those shown (`values`: each one's settings), the analysis's first. */
function namedBy(settings: AnalysisSetting[], values: Record<string, unknown>[]): AnalysisSetting[] {
  const own = settings.filter((each) => each.of === "analysis"
    && new Set(values.filter((value) => each.name in value).map((value) => settingText(value[each.name]))).size > 1);
  return [...own, ...runSettings(settings)];
}

/** `values` as a table: a row per run analysis shown (those with no cell here left out), a column per
 * checkpoint any of them was analysed at, ordered as asked; ★ the best value shown in each column. */
export function resultsTable(values: AnalysisValues, arranged: Arranged): ResultsTable {
  const { analyses, shown, settings, order, better } = arranged;
  const byAnalysis = new Map<string, Map<number, AnalysisCell>>();
  for (const cell of values.cells) {
    if (arranged.entry !== undefined && cell.entry !== arranged.entry) continue;
    const key = analysisKey(cell.launch, cell.experiment, cell.settings);
    byAnalysis.set(key, (byAnalysis.get(key) ?? new Map()).set(cell.at ?? cell.checkpoint, cell));
  }
  const cellsOf = (each: RunAnalysis) => byAnalysis.get(analysisKey(each.run.launch, each.run.experiment, each.analysis));
  const shownAnalyses = analyses.filter((each) => shown.has(each.key) && cellsOf(each) !== undefined);
  const named = namedBy(settings, shownAnalyses.map((each) => each.settings));
  const labels = settingLabels(settings);
  const columns = [...new Set(shownAnalyses.flatMap((each) => [...cellsOf(each)!.keys()]))].sort((a, b) => a - b);
  const rows: TableRow[] = shownAnalyses.map((each) => {
    const of = cellsOf(each)!;
    return { analysis: each, name: runName(each.settings, named, labels), cells: columns.map((checkpoint) => of.get(checkpoint) ?? null) };
  });
  if ("settings" in order) {
    const compare = bySettings(order.settings);
    rows.sort((a, b) => compare(a.analysis.settings, b.analysis.settings));
  } else {
    const at = (row: TableRow) => row.cells[order.column]?.value ?? null;
    rows.sort((a, b) => {
      const [x, y] = [at(a), at(b)];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;               // no value: last
      return order.ascending ? x - y : y - x;
    });
  }
  const best = columns.map((_, column) => {
    if (better === null) return new Set<number>();
    const values = rows.map((row) => row.cells[column]?.value ?? null);
    const finite = values.filter((value): value is number => value !== null && Number.isFinite(value));
    if (finite.length === 0) return new Set<number>();
    const top = better === "higher" ? Math.max(...finite) : Math.min(...finite);
    return new Set(values.flatMap((value, row) => (value === top ? [row] : [])));
  });
  return { columns, along: values.along, rows, best };
}

/** A setting a grid can be laid out over: one the analyses differ in, not a seed. `name` is the core's
 * (a training setting the analysis has one of its own of is `training <name>` there). */
export interface Layable {
  name: string;
  label: string;
  values: unknown[];
}

/** The settings a grid of the analyses can be laid out over, the analysis's own first. */
export function layableSettings(settings: AnalysisSetting[]): Layable[] {
  const labels = settingLabels(settings);
  const own = new Set(settings.filter((each) => each.of === "analysis").map((each) => each.name));
  return settings.filter((each) => !each.seed && each.values.length > 1)
    .sort((a, b) => Number(a.of !== "analysis") - Number(b.of !== "analysis"))
    .map((each) => {
      const clash = each.of === "training" && own.has(each.name);
      const label = labels.get(each.name) ?? each.name;
      return { name: clash ? `training ${each.name}` : each.name, label: clash ? `training ${label}` : label, values: each.values };
    });
}

/** A place along training as said: a share as a percent of training, an iteration as itself. */
export function placeText(along: string, at: number): string {
  return along === "share" ? axisText("share", at) : valueText(at);
}

/** The table's rows as lines over training (each run's values at its checkpoints), for `AcrossFigure`. */
export function tableLines(table: ResultsTable, values: AnalysisValues): Across {
  return {
    quantity: values.quantity, field: values.field, x: table.along === "share" ? "share of training" : "training iteration", notes: [],
    lines: table.rows.map((row) => ({
      name: row.name, settings: row.analysis.settings,
      points: row.cells.flatMap((cell, column) => (cell === null || cell.value === null ? [] : [{
        x: table.columns[column]!, sessions: 1, mean: cell.value, deviation: null, low: cell.low ?? cell.value, high: cell.high ?? cell.value,
      }])),
    })),
  };
}

/** Lines (a run analysis or a seed group each) of the analyses shown, ordered by `order` settings and
 * named as the page names runs. */
export function arrangedRuns<Line extends { name: string; settings: Record<string, unknown> }>(
  lines: Line[], settings: AnalysisSetting[], isShown: (values: Record<string, unknown>) => boolean, order: string[]): Line[] {
  const kept = lines.filter((line) => isShown(line.settings));
  const named = namedBy(settings, kept.map((line) => line.settings));
  const labels = settingLabels(settings);
  const compare = bySettings(order);
  return kept.sort((a, b) => compare(a.settings, b.settings)).map((line) => ({ ...line, name: runName(line.settings, named, labels) }));
}

/** `across` with its lines arranged (`arrangedRuns`). */
export function arrangedLines(across: Across, settings: AnalysisSetting[], isShown: (values: Record<string, unknown>) => boolean, order: string[]): Across {
  return { ...across, lines: arrangedRuns(across.lines, settings, isShown, order) };
}
