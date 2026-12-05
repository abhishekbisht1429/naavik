/** Analyses compared across the checkpoints they analysed: for a tag, a
 * chart whose x axis is the training iteration each analysed checkpoint was
 * saved at (the summary's `source iteration` column) and whose y axis is a
 * metric field of the analysis (`last`, `best`, `mean_last_n`). A line per
 * setting that still differs (the source's varied values, the analysis's
 * own); with seed groups, a group's mean with a mean ± std band. */

import type { ChartData, ChartLine } from "../../ui/Chart";
import { valueText } from "../../ui/format";
import { type Scheme, seriesColor, withAlpha } from "../../ui/palette";
import type { TagChart } from "./curves";
import { type GroupRow, groupStats, hyperparameterColumns, type SessionRow, sessionValue, type Summary } from "./tables";

/** The column the summary names a checkpoint's training iteration with
 * (`reporting/summary.py`: `source ` + `iteration`). */
export const SOURCE_ITERATION = "source iteration";

/** Whether the summary compares analyses of checkpoints at more than one
 * training iteration (only then does it have the column). */
export function comparesCheckpoints(summary: Summary): boolean {
  return summary.columns.some((column) => column.name === SOURCE_ITERATION);
}

/** The field drawn when none is picked: the mean of the last N points when
 * reported (steadier than one point), else the last value. */
export function defaultField(summary: Summary): string {
  return summary.fields.includes("mean_last_n") ? "mean_last_n" : "last";
}

interface Point {
  /** Whose value it is: a session id or a group's name. */
  owner: string;
  line: string;
  iteration: number;
  value: number | null;
  std?: number | null;
}

/** A line's name: the settings besides the iteration that tell it apart. */
function lineName(hyperparameters: Record<string, unknown>, names: string[]): string {
  return names.map((name) => `${name}=${valueText(hyperparameters[name])}`).join(", ");
}

function iterationOf(hyperparameters: Record<string, unknown>): number | null {
  const value = hyperparameters[SOURCE_ITERATION];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The chart of `tag`'s `field` across checkpoints, and what it leaves out. */
export function checkpointsChart(summary: Summary, tag: string, field: string, scheme: Scheme): TagChart {
  const grouped = summary.groups !== null;
  const names = hyperparameterColumns(summary, grouped)
    .map((column) => column.name)
    .filter((name) => name !== SOURCE_ITERATION);
  const notes: string[] = [];
  const points: Point[] = [];
  const add = (owner: string, hyperparameters: Record<string, unknown>, value: number | null, std?: number | null) => {
    const iteration = iterationOf(hyperparameters);
    if (iteration === null) {
      notes.push(`${owner}: no checkpoint iteration recorded, left out`);
      return;
    }
    points.push({ owner, line: lineName(hyperparameters, names), iteration, value, std });
  };
  if (grouped) {
    for (const group of summary.groups as GroupRow[]) {
      const stats = groupStats(group, tag, field);
      add(group.name, group.hyperparameters, stats?.mean ?? null, stats?.std ?? null);
    }
  } else {
    for (const session of summary.sessions as SessionRow[]) add(session.session_id, session.hyperparameters, sessionValue(session, tag, field));
  }

  const steps = [...new Set(points.map((point) => point.iteration))].sort((a, b) => a - b);
  const lineNames = [...new Set(points.map((point) => point.line))];
  const lines: ChartLine[] = [];
  const bands: ChartData["bands"] = [];
  lineNames.forEach((name, index) => {
    const color = seriesColor(index, scheme);
    const at = new Map<number, Point>();
    for (const point of points.filter((each) => each.line === name)) {
      const taken = at.get(point.iteration);
      if (taken) {
        notes.push(`${point.owner}: same settings and checkpoint iteration as ${taken.owner}, only ${taken.owner} drawn`);
        continue;
      }
      at.set(point.iteration, point);
    }
    const value = (pick: (point: Point) => number | null) => steps.map((step) => {
      const point = at.get(step);
      return point === undefined ? null : pick(point);
    });
    const label = name || tag;
    lines.push({ label, color, width: 2, values: value((point) => point.value) });
    if (grouped && [...at.values()].some((point) => typeof point.std === "number")) {
      const spread = (sign: number) => (point: Point) => (point.value === null ? null : point.value + sign * (point.std ?? 0));
      const first = lines.length;
      lines.push(
        { label: `${label} +std`, color, width: 0, values: value(spread(1)), unlisted: true },
        { label: `${label} -std`, color, width: 0, values: value(spread(-1)), unlisted: true },
      );
      bands.push({ upper: first, lower: first + 1, fill: withAlpha(color, 0.18) });
    }
  });
  const missing = points.filter((point) => point.value === null).map((point) => point.owner);
  if (missing.length) notes.push(`no ${field} of ${tag}: ${missing.join(", ")}`);
  return { data: { steps, lines, bands }, notes };
}
