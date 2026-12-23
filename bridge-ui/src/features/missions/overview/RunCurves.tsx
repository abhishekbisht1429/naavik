/** Runs' curves of a tag over training, as the Comparisons page reads them (`useCurves`): each run's line and its
 * configuration's band (the runs of one configuration are one seed group, by the rule the overview places them
 * by), the groups named as the reader knows the runs (`namedAs`). */

import { type Curves, useCurves } from "../../../api/presentation";
import { CurvesFigure, useFigurePreferences, withGroupNames } from "../../../ui/figures";
import { comparisonQuery } from "../../comparisons/search";
import type { Overview } from "./overview";

type Run = Overview["experiments"][number];

export function RunCurves({ tag, runs, label, named, figureLabel }: {
  tag: string; runs: readonly Run[]; label?: string;
  /** The curves with their groups named (`namedAs`). */
  named: (curves: Curves) => Curves;
  figureLabel: string;
}) {
  const [{ pointsPerLine }] = useFigurePreferences();
  const launches = [...new Set(runs.map((run) => run.launch))];
  const query = {
    ...comparisonQuery({ mission: launches, run: [], metric: [], seed_groups: true, experiment: runs.map((run) => `${run.launch}/${run.name}`) }),
    quantity: tag, max_points: pointsPerLine,
  };
  const curves = useCurves(query);
  return (
    <div aria-label={`${tag} over training`}>
      <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 2 }}>{label ?? `${tag} over training`}</div>
      {curves.data ? <CurvesFigure curves={named(curves.data)} label={figureLabel} />
        : <span className="mo-dim" style={{ fontSize: 12 }}>{curves.isError ? "its curves cannot be read" : "reading its curves…"}</span>}
    </div>
  );
}

/** `curves` with each seed group (a configuration's runs) named by `name` of the runs in it (a line's session is its
 * run), as `A2`; each line by `session`, when given. */
export function namedAs(curves: Curves, name: (runs: readonly string[]) => string, session?: (id: string) => string): Curves {
  const members = new Map<string, string[]>();
  for (const line of curves.lines) {
    if (line.group !== null && line.group !== undefined) members.set(line.group, [...(members.get(line.group) ?? []), line.session_id]);
  }
  return withGroupNames(curves, (group) => name(members.get(group) ?? []), session);
}
