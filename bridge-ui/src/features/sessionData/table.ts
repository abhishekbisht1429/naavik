/** A table as `data_recorder` writes it: CSV with a header row (Python's
 * `csv` module: fields quoted when needed, a quote doubled). */

export interface DataTable {
  columns: string[];
  /** Each row's cells, as written. */
  rows: string[][];
}

/** The table a CSV text holds; an error when its rows differ in length. */
export function readCsv(text: string): DataTable {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += char;
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  const [columns = [], ...rows] = records;
  const uneven = rows.findIndex((row) => row.length !== columns.length);
  if (uneven !== -1) {
    throw new Error(`row ${uneven + 1} has ${rows[uneven]?.length} cells, the header ${columns.length}`);
  }
  return { columns, rows };
}

/** A cell as a number (`nan`, `inf`, `-inf` as Python writes them); null
 * when it is not one. */
export function cellNumber(text: string): number | null {
  const cell = text.trim();
  if (cell === "nan") return NaN;
  if (cell === "inf") return Infinity;
  if (cell === "-inf") return -Infinity;
  const value = cell === "" ? NaN : Number(cell);
  return Number.isNaN(value) ? null : value;
}

/** A column's cells as numbers (`nan`, `inf`, `-inf` as Python writes
 * them); null when any cell is not a number (a column of names). */
export function numericColumn(table: DataTable, column: number): number[] | null {
  const values: number[] = [];
  for (const row of table.rows) {
    const value = cellNumber(row[column] ?? "");
    if (value === null) return null;
    values.push(value);
  }
  return values;
}
