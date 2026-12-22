/** Starting a new analysis mission over a training launch's checkpoints
 * with an analysis session file: **Analyse selected checkpoints** (the checkpoints `picks`
 * names), where offered **Analyse matching** (the checkpoints a rule
 * chooses, the rule kept in the mission file, so a later launch of it takes
 * those that match then) and **Analyse when it ends** (each experiment's
 * newest checkpoint, chosen when its analysis starts). Each opens the
 * mission builder on a draft; nothing is saved or launched here. */

import { Button } from "@mantine/core";

import { ButtonLink } from "../../ui/links";
import type { CheckpointRule, Picks } from "../missions/draft";

/** A rule over a mission's checkpoints (of `experiments`; none: every one)
 * and how many it matches now. */
export interface RuleMatching {
  rule: CheckpointRule;
  experiments: string[];
  count: number;
}

/** How many checkpoints `picks` names. */
export function pickedCount(picks: Picks): number {
  return Object.values(picks).reduce((count, iterations) => count + iterations.length, 0);
}

export interface AnalyseWith {
  mission: string;
  picks: Picks;
  /** Also offer an analysis of the checkpoints this rule chooses. */
  matching?: RuleMatching;
  /** The hosts file's host the launch ran on (suggested for the analysis); null: unknown. */
  host: string | null;
  /** Also offer an analysis run after the whole mission ends. */
  offerWhenItEnds?: boolean;
}

/** The ways to start an analysis of `mission` with `sessionFile` (null:
 * none chosen yet, each disabled). */
export function AnalyseLinks({ mission, picks, host, matching, offerWhenItEnds = false, sessionFile }: AnalyseWith & {
  sessionFile: string | null;
}) {
  const count = pickedCount(picks);
  const onHost = host ? { host } : {};
  return (
    <>
      {count > 0 && sessionFile ? (
        <ButtonLink to="/missions/new" search={{ from: sessionFile, analyse: mission, picks, ...onHost }} size="xs">
          Analyse selected checkpoints ({count})
        </ButtonLink>
      ) : (
        <Button size="xs" disabled>
          Analyse selected checkpoints ({count})
        </Button>
      )}
      {matching && (matching.count > 0 && sessionFile ? (
        <ButtonLink to="/missions/new" variant="light" size="xs"
          search={{ from: sessionFile, analyse: mission, rule: matching.rule,
            ...(matching.experiments.length ? { experiments: matching.experiments } : {}), ...onHost }}
          title="A new analysis mission that keeps the rule: launching it again later takes the checkpoints that match then">
          Analyse matching ({matching.count})
        </ButtonLink>
      ) : (
        <Button size="xs" variant="light" disabled>Analyse matching ({matching.count})</Button>
      ))}
      {offerWhenItEnds && (sessionFile ? (
        <ButtonLink to="/missions/new" variant="light"
          search={{ from: sessionFile, analyse: mission, afterIt: true, ...onHost }} size="xs"
          title="An analysis that runs after this launch, on each experiment's newest checkpoint when it ends">
          Analyse when it ends
        </ButtonLink>
      ) : (
        <Button size="xs" variant="light" disabled>Analyse when it ends</Button>
      ))}
    </>
  );
}
