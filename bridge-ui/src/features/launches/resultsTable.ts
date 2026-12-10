/** The results page's arranging of what the core presents of the analyses
 * of a training's checkpoints: runs named by the settings they differ in,
 * kept or hidden by the settings picked ("Show runs where"), ordered by
 * settings or by a column's values, and their cells turned into a table
 * (a row per run, a column per checkpoint) or into lines (one per run).
 * Nothing here computes a value: every number is a cell's. */

import type { AnalysedRun, AnalysisCell, AnalysisSetting, AnalysisValues } from "../../api/analysis";
import type { Across } from "../../api/presentation";
import { settingText } from "../../ui/format";

/** A setting's values kept (said as `settingText`); a setting not named keeps all. */
export type Where = Record<string, string[]>;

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

/** Whether settings `values` are kept by `where`. A setting the values do not have (a seed group's seed)
 * is not a reason to hide them. */
export function kept(values: Record<string, unknown>, where: Where): boolean {
  return Object.entries(where).every(([name, allowed]) => !(name in values) || allowed.includes(settingText(values[name])));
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

/** A run of the table: who it is, what it is called, and its cell at each column (null: not analysed there). */
export interface TableRow {
  run: AnalysedRun;
  name: string;
  cells: (AnalysisCell | null)[];
}

export interface ResultsTable {
  /** The checkpoints, least first: each a column. */
  columns: number[];
  rows: TableRow[];
  /** Per column, the rows whose value is the best shown there (none: no best asked). */
  best: Set<number>[];
}

export interface Arranged {
  /** The runs, as `analysis_quantities` gives them. */
  runs: AnalysedRun[];
  settings: AnalysisSetting[];
  /** The values kept of the training's settings and of the analysis's own; each of the analysis's own
   * that differs is kept at one value (a run has one cell per checkpoint). */
  where: Where;
  /** Ordered by these settings, or by a column's values (`column`: its index; highest first unless `ascending`). */
  order: { settings: string[] } | { column: number; ascending: boolean };
  /** Which way the best lies (null: none marked). */
  better: "higher" | "lower" | null;
  /** Only cells of this entry (left out: a single value). */
  entry?: string | null;
}

const runKey = (launch: string, experiment: string) => `${launch}\u0000${experiment}`;

/** `values` as a table: a row per run kept by `where` (runs never analysed here left out), a column per
 * checkpoint any of them was analysed at, ordered as asked; ★ the best value shown in each column. */
export function resultsTable(values: AnalysisValues, arranged: Arranged): ResultsTable {
  const { runs, settings, where, order, better } = arranged;
  const cells = values.cells.filter((cell) => kept(cell.settings, where) && (arranged.entry === undefined || cell.entry === arranged.entry));
  const byRun = new Map<string, Map<number, AnalysisCell>>();
  for (const cell of cells) {
    const key = runKey(cell.launch, cell.experiment);
    byRun.set(key, (byRun.get(key) ?? new Map()).set(cell.checkpoint, cell));
  }
  const varied = runSettings(settings);
  const labels = settingLabels(settings);
  const shownRuns = runs.filter((run) => byRun.has(runKey(run.launch, run.experiment)) && kept(run.settings, where));
  const columns = [...new Set(shownRuns.flatMap((run) => [...byRun.get(runKey(run.launch, run.experiment))!.keys()]))].sort((a, b) => a - b);
  const rows: TableRow[] = shownRuns.map((run) => {
    const of = byRun.get(runKey(run.launch, run.experiment))!;
    return { run, name: runName(run.settings, varied, labels), cells: columns.map((checkpoint) => of.get(checkpoint) ?? null) };
  });
  if ("settings" in order) {
    const compare = bySettings(order.settings);
    rows.sort((a, b) => compare(a.run.settings, b.run.settings));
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
    const shown = rows.map((row) => row.cells[column]?.value ?? null);
    const finite = shown.filter((value): value is number => value !== null && Number.isFinite(value));
    if (finite.length === 0) return new Set<number>();
    const top = better === "higher" ? Math.max(...finite) : Math.min(...finite);
    return new Set(shown.flatMap((value, row) => (value === top ? [row] : [])));
  });
  return { columns, rows, best };
}

/** The table's rows as lines over training (each run's values at its checkpoints), for `AcrossFigure`. */
export function tableLines(table: ResultsTable, values: AnalysisValues): Across {
  return {
    quantity: values.quantity, field: values.field, x: "training iteration", notes: [],
    lines: table.rows.map((row) => ({
      name: row.name, settings: row.run.settings,
      points: row.cells.flatMap((cell, column) => (cell === null || cell.value === null ? [] : [{
        x: table.columns[column]!, sessions: 1, mean: cell.value, deviation: null, low: cell.low ?? cell.value, high: cell.high ?? cell.value,
      }])),
    })),
  };
}

/** Lines (a run or a seed group each) kept by `where`, ordered by `order` settings and named as the page
 * names runs. */
export function arrangedRuns<Line extends { name: string; settings: Record<string, unknown> }>(
  lines: Line[], settings: AnalysisSetting[], where: Where, order: string[]): Line[] {
  const varied = runSettings(settings);
  const labels = settingLabels(settings);
  const compare = bySettings(order);
  return lines.filter((line) => kept(line.settings, where)).sort((a, b) => compare(a.settings, b.settings))
    .map((line) => ({ ...line, name: runName(line.settings, varied, labels) }));
}

/** `across` with its lines arranged (`arrangedRuns`). */
export function arrangedLines(across: Across, settings: AnalysisSetting[], where: Where, order: string[]): Across {
  return { ...across, lines: arrangedRuns(across.lines, settings, where, order) };
}
