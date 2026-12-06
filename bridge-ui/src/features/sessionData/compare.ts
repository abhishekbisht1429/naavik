/** Two experiments' recorded data compared: what both recorded, an array's
 * difference, two tables joined row by row. */

import type { NdArray } from "./npy";
import { cellNumber, numericColumn, type DataTable } from "./table";
import { finiteRange, recordedNames, type DataSaved } from "./views";

/** An experiment of a mission. */
export interface ExperimentRef {
  mission: string;
  experiment: string;
}

const sameRef = (one: ExperimentRef, other: ExperimentRef) => one.mission === other.mission && one.experiment === other.experiment;

/** The experiments marked for comparison after marking (or unmarking)
 * `ref`: at most two, A then B; a third mark replaces B. */
export function toggledMark(marked: ExperimentRef[], ref: ExperimentRef): ExperimentRef[] {
  if (marked.some((other) => sameRef(other, ref))) return marked.filter((other) => !sameRef(other, ref));
  return marked.length < 2 ? [...marked, ref] : [marked[0]!, ref];
}

/** Which of A and B `ref` is marked as, if either. */
export function markOf(marked: ExperimentRef[], ref: ExperimentRef): "A" | "B" | null {
  const index = marked.findIndex((other) => sameRef(other, ref));
  return index === 0 ? "A" : index === 1 ? "B" : null;
}

/** The names both recorded, in A's order, and those only one did. */
export function sharedNames(a: DataSaved[], b: DataSaved[]): { shared: string[]; onlyA: string[]; onlyB: string[] } {
  const namesA = recordedNames(a).map((entry) => entry.name);
  const namesB = new Set(recordedNames(b).map((entry) => entry.name));
  return {
    shared: namesA.filter((name) => namesB.has(name)),
    onlyA: namesA.filter((name) => !namesB.has(name)),
    onlyB: [...namesB].filter((name) => !namesA.includes(name)),
  };
}

/** `name`'s file at each iteration both recorded it, oldest first: [A's, B's]. */
export function sharedFiles(a: DataSaved[], b: DataSaved[], name: string): [DataSaved, DataSaved][] {
  const filesOf = (saved: DataSaved[]) => recordedNames(saved).find((entry) => entry.name === name)?.files ?? [];
  const byIteration = new Map(filesOf(b).map((file) => [file.iteration, file]));
  return filesOf(a).flatMap((file) => {
    const other = byIteration.get(file.iteration);
    return other ? [[file, other] as [DataSaved, DataSaved]] : [];
  });
}

const sameShape = (a: number[], b: number[]) => a.length === b.length && a.every((size, axis) => size === b[axis]);

/** A − B, element by element; null when their shapes differ. */
export function difference(a: NdArray, b: NdArray): NdArray | null {
  if (!sameShape(a.shape, b.shape)) return null;
  return { shape: a.shape, dtype: "float64", values: a.values.map((value, index) => value - (b.values[index] ?? NaN)) };
}

export interface DifferenceSummary {
  /** The greatest and the mean |A − B| of the finite differences. */
  maxAbs: number;
  meanAbs: number;
  /** Elements whose difference is not finite (NaN or infinite on a side). */
  nonfinite: number;
  /** Elements that differ at all. */
  differing: number;
}

export function differenceSummary(difference: NdArray): DifferenceSummary {
  let maxAbs = 0;
  let total = 0;
  let finite = 0;
  let differing = 0;
  for (const value of difference.values) {
    if (!Number.isFinite(value)) continue;
    const size = Math.abs(value);
    finite += 1;
    total += size;
    if (size > maxAbs) maxAbs = size;
    if (size > 0) differing += 1;
  }
  return { maxAbs, meanAbs: finite ? total / finite : 0, nonfinite: difference.values.length - finite, differing };
}

/** The range spanning both arrays' finite values: one scale for both. */
export function sharedRange(a: NdArray, b: NdArray): [number, number] | null {
  const ranges = [finiteRange(a.values), finiteRange(b.values)].filter((range): range is [number, number] => range !== null);
  if (ranges.length === 0) return null;
  return [Math.min(...ranges.map((range) => range[0])), Math.max(...ranges.map((range) => range[1]))];
}

/** A range symmetric around 0 spanning a difference: 0 in its middle. */
export function symmetricRange(difference: NdArray): [number, number] {
  const range = finiteRange(difference.values) ?? [0, 0];
  const reach = Math.max(Math.abs(range[0]), Math.abs(range[1])) || 1;
  return [-reach, reach];
}

export interface JoinedColumn {
  name: string;
  /** Numbers in both tables: shown with A − B. */
  numeric: boolean;
}

export interface JoinedRow {
  key: string;
  /** Each joined column's cell in A and in B (null: the row is not in it). */
  a: (string | null)[];
  b: (string | null)[];
  /** A − B of each numeric column (null for another column, or a row on one side). */
  differences: (number | null)[];
}

export interface JoinedTables {
  /** The column rows are matched by; null: by row number. */
  keyColumn: string | null;
  columns: JoinedColumn[];
  rows: JoinedRow[];
  /** Columns only one table has (not joined). */
  onlyA: string[];
  onlyB: string[];
}

/** A column both tables have whose cells are unique, non-numeric names in each. */
function keyColumnOf(a: DataTable, b: DataTable): string | null {
  const unique = (table: DataTable, index: number) =>
    numericColumn(table, index) === null && new Set(table.rows.map((row) => row[index])).size === table.rows.length;
  return a.columns.find((name, index) => b.columns.includes(name) && unique(a, index) && unique(b, b.columns.indexOf(name))) ?? null;
}

/** A and B row by row: by a key column when both have one (a column of
 * unique names), else by row number; the columns both have, side by side. */
export function joinTables(a: DataTable, b: DataTable): JoinedTables {
  const keyColumn = keyColumnOf(a, b);
  const columns = a.columns.filter((name) => name !== keyColumn && b.columns.includes(name)).map((name) => ({
    name, numeric: numericColumn(a, a.columns.indexOf(name)) !== null && numericColumn(b, b.columns.indexOf(name)) !== null,
  }));
  const keyOf = (table: DataTable) => (row: string[], index: number) =>
    keyColumn === null ? String(index) : row[table.columns.indexOf(keyColumn)] ?? "";
  const rowsA = new Map(a.rows.map((row, index) => [keyOf(a)(row, index), row]));
  const rowsB = new Map(b.rows.map((row, index) => [keyOf(b)(row, index), row]));
  const keys = [...rowsA.keys(), ...[...rowsB.keys()].filter((key) => !rowsA.has(key))];
  const cell = (table: DataTable, row: string[] | undefined, name: string) => (row ? row[table.columns.indexOf(name)] ?? null : null);
  const rows = keys.map((key): JoinedRow => {
    const rowA = rowsA.get(key);
    const rowB = rowsB.get(key);
    const cellsA = columns.map((column) => cell(a, rowA, column.name));
    const cellsB = columns.map((column) => cell(b, rowB, column.name));
    return {
      key, a: cellsA, b: cellsB,
      differences: columns.map((column, index) => {
        const left = cellsA[index];
        const right = cellsB[index];
        const [first, second] = [left, right].map((text) => (text == null ? null : cellNumber(text)));
        return column.numeric && first != null && second != null ? first - second : null;
      }),
    };
  });
  return {
    keyColumn, columns, rows,
    onlyA: a.columns.filter((name) => name !== keyColumn && !b.columns.includes(name)),
    onlyB: b.columns.filter((name) => name !== keyColumn && !a.columns.includes(name)),
  };
}
