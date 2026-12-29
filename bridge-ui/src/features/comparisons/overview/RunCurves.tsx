/** Runs' curves of a tag over training, as the Comparisons page draws them (`TagCurves`: kept up to date, a long
 * curve's range asked in full detail when zoomed into): each run's line and its configuration's band (the runs of
 * one configuration are one seed group, by the rule the overview places them by), the groups named as the reader
 * knows the runs (`namedAs`). */

import type { Curves } from "../../../api/presentation";
import { withGroupNames } from "../../../ui/figures";
import { TagCurves } from "../TagCurves";
import type { Overview } from "./overview";

type Run = Overview["experiments"][number];

export function RunCurves({ tag, runs, label, named, figureLabel, detailed }: {
  tag: string; runs: readonly Pick<Run, "launch" | "name">[]; label?: string;
  /** The curves with their groups named (`namedAs`). */
  named: (curves: Curves) => Curves;
  figureLabel: string;
  /** As `TagCurves` takes it (false: no range is asked for in full detail). */
  detailed?: boolean;
}) {
  const search = {
    mission: [...new Set(runs.map((run) => run.launch))], run: [], metric: [], seed_groups: true,
    experiment: runs.map((run) => `${run.launch}/${run.name}`),
  };
  return (
    <div aria-label={`${tag} over training`}>
      <div className="mo-dim" style={{ fontSize: 11.5, marginBottom: 2 }}>{label ?? `${tag} over training`}</div>
      <TagCurves tag={tag} search={search} label={figureLabel} named={named} detailed={detailed} />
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
