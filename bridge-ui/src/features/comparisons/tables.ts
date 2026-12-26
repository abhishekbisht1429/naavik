/** The columns of a comparison's tables: a row per session or per seed
 * group, the hyperparameters that differ, then each metric's fields. */

import type { Model } from "../../api/models";
import { valueText } from "../../ui/format";

export type Summary = Model<"SummaryView">;
export type SessionRow = Summary["sessions"][number];
export type GroupRow = NonNullable<Summary["groups"]>[number];
export type Stats = Model<"StatsView">;

/** A metric field's header: `loss best`, `loss mean10`. */
export function fieldHeader(tag: string, field: string, lastN: number | null): string {
  return `${tag} ${field === "mean_last_n" ? `mean${lastN ?? ""}` : field}`;
}

/** One session's value of a metric field (null: it has none). */
export function sessionValue(row: SessionRow, tag: string, field: string): number | null {
  const metric = row.metrics[tag];
  if (!metric) return null;
  const value = metric[field as "last" | "best" | "mean_last_n"];
  return typeof value === "number" ? value : null;
}

/** A group's stats of a metric field. */
export function groupStats(row: GroupRow, tag: string, field: string): Stats | undefined {
  return row.stats.find((item) => item.tag === tag && item.field === field)?.stats;
}

/** Stats as people read them: `0.512 ± 0.031 (n=3)`; members without a
 * value said too. */
export function statsText(stats: Stats | undefined): string {
  if (!stats || stats.mean === null) return "";
  const spread = stats.std === null ? "" : ` ± ${valueText(stats.std)}`;
  const left = stats.missing + stats.nonfinite;
  return `${valueText(stats.mean)}${spread} (n=${stats.n}${left ? `, ${left} without` : ""})`;
}

/** A group's cell of a setting: its value; where its members do not agree (runs of one configuration whose code
 * differs, say), each of their values. */
export function groupCell(row: GroupRow, name: string): string {
  const several = row.varies[name];
  return several ? several.map((value) => valueText(value)).join(" · ") : valueText(row.hyperparameters[name]);
}

/** The columns shown as hyperparameters: in the groups table, not the seed. */
export function hyperparameterColumns(summary: Summary, grouped: boolean) {
  return summary.columns.filter((column) => !(grouped && column.seed));
}
