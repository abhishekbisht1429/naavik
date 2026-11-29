/** A tag's curves as a chart draws them: the steps of every session and
 * band together, a line per session, and per seed group its mean with two
 * bands (mean ± std, and lighter min to max). A session is colored as its
 * group when grouped, else as itself; its line is then thin. */

import type { Model } from "../../api/models";
import type { ChartData, ChartLine } from "../../ui/Chart";
import { type Scheme, seriesColor, withAlpha } from "../../ui/palette";

export type Curves = Model<"CurvesView">;

/** What one chart of `tag` shows, and the curves it shows reduced. */
export interface TagChart {
  data: ChartData;
  /** What the chart leaves out, said: "lr0.1/s1: 2000 of 51234 points
   * shown (reduced, its extremes kept)", "lr0.1/s2: 3 values not finite left out". */
  notes: string[];
}

function aligned(steps: number[], points: { step: number }[], value: (index: number) => number | null) {
  const at = new Map(points.map((point, index) => [point.step, index]));
  return steps.map((step) => {
    const index = at.get(step);
    return index === undefined ? null : value(index);
  });
}

export function tagChart(curves: Curves, tag: string, groupOf: Record<string, string | null>, scheme: Scheme): TagChart {
  const sessions = curves.sessions.filter((curve) => curve.tag === tag);
  const bands = curves.bands.filter((band) => band.tag === tag);
  const banded = new Set(bands.map((band) => band.group));
  const identity = (session: string) => {
    const group = groupOf[session];
    return group && banded.has(group) ? `group:${group}` : `session:${session}`;
  };
  const identities = [...new Set([...bands.map((band) => `group:${band.group}`), ...sessions.map((curve) => identity(curve.session_id))])];
  const color = (key: string) => seriesColor(identities.indexOf(key), scheme);
  const steps = [...new Set([...sessions, ...bands].flatMap((series) => series.points.map((point) => point.step)))].sort((a, b) => a - b);

  const lines: ChartLine[] = sessions.map((curve) => {
    const key = identity(curve.session_id);
    const inGroup = key.startsWith("group:");
    return {
      label: curve.session_id,
      color: inGroup ? withAlpha(color(key), 0.45) : color(key),
      width: inGroup ? 1 : 2,
      values: aligned(steps, curve.points, (index) => curve.points[index]!.value),
    };
  });
  const filled: ChartData["bands"] = [];
  for (const band of bands) {
    const base = color(`group:${band.group}`);
    const stat = (pick: (stats: Model<"StatsView">) => number | null) =>
      aligned(steps, band.points, (index) => pick(band.points[index]!.stats));
    const spread = (sign: number) => stat((stats) => (stats.mean === null ? null : stats.mean + sign * (stats.std ?? 0)));
    const first = lines.length;
    lines.push(
      { label: `${band.group} mean`, color: base, width: 2, values: stat((stats) => stats.mean) },
      { label: `${band.group} +std`, color: base, width: 0, values: spread(1), unlisted: true },
      { label: `${band.group} -std`, color: base, width: 0, values: spread(-1), unlisted: true },
      { label: `${band.group} max`, color: base, width: 0, values: stat((stats) => stats.max), unlisted: true },
      { label: `${band.group} min`, color: base, width: 0, values: stat((stats) => stats.min), unlisted: true },
    );
    filled.push({ upper: first + 1, lower: first + 2, fill: withAlpha(base, 0.22) }, { upper: first + 3, lower: first + 4, fill: withAlpha(base, 0.08) });
  }
  const notes = [
    ...[...sessions.map((curve) => [curve.session_id, curve.points.length, curve.reduced_from] as const),
      ...bands.map((band) => [`${band.group} band`, band.points.length, band.reduced_from] as const)]
      .filter(([, , from]) => from !== null)
      .map(([name, kept, from]) => `${name}: ${kept} of ${from} points shown (reduced, its extremes kept)`),
    ...sessions.filter((curve) => curve.nonfinite > 0).map((curve) => `${curve.session_id}: ${curve.nonfinite} values not finite left out`),
  ];
  return { data: { steps, lines, bands: filled }, notes };
}
