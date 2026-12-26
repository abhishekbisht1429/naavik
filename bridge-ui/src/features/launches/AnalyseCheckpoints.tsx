/** Starting a new analysis of a training launch's checkpoints with an
 * analysis session file: **Analyse selected checkpoints** (the checkpoints
 * `picks` names), where offered **Analyse matching** (the checkpoints a rule
 * chooses now) and **Analyse when it ends** (each experiment's newest
 * checkpoint, chosen when its analysis starts). Each opens the launch box
 * (`LaunchAnalysis`) on a launch of the session file's own mission: one
 * mission per analysis session file, each analysis a launch of it. Nothing
 * is launched before its box is previewed and confirmed. */

import { Button, Text } from "@mantine/core";
import { useState } from "react";

import { AnchorLink } from "../../ui/links";
import type { CheckpointRule, Picks } from "../missions/draft";
import { plural } from "../missions/describe";
import { type Analysed, LaunchAnalysis } from "../sessions/LaunchSession";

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

/** An analysis asked for: what it analyses, how the box names it, and the mission builder opened on the same
 * (for a host that takes no session file by itself). */
interface Asked {
  analysed: Analysed;
  what: string;
  builder: { picks: Picks } | { rule: CheckpointRule; experiments?: string[] } | { afterIt: true };
}

/** The ways to start an analysis of `mission` with `sessionFile` (null:
 * none chosen yet, each disabled). */
export function AnalyseLinks({ mission, picks, host, matching, offerWhenItEnds = false, sessionFile }: AnalyseWith & {
  sessionFile: string | null;
}) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const count = pickedCount(picks);
  const onHost = host ? { host } : {};
  return (
    <>
      <Button size="xs" disabled={count === 0 || !sessionFile}
        onClick={() => setAsked({
          analysed: { mission, picks }, what: plural(count, "selected checkpoint"), builder: { picks },
        })}>
        Analyse selected checkpoints ({count})
      </Button>
      {matching && (
        <Button size="xs" variant="light" disabled={matching.count === 0 || !sessionFile}
          title="The checkpoints the rule matches now"
          onClick={() => setAsked({
            analysed: { mission, rule: { ...matching.rule }, experiments: matching.experiments },
            what: `${plural(matching.count, "checkpoint")} matching the rule`,
            builder: { rule: matching.rule, ...(matching.experiments.length ? { experiments: matching.experiments } : {}) },
          })}>
          Analyse matching ({matching.count})
        </Button>
      )}
      {offerWhenItEnds && (
        <Button size="xs" variant="light" disabled={!sessionFile}
          title="An analysis that runs after this launch, on each experiment's newest checkpoint when it ends"
          onClick={() => setAsked({
            analysed: { mission, when_it_ends: true }, what: "each run's newest checkpoint when it ends", builder: { afterIt: true },
          })}>
          Analyse when it ends
        </Button>
      )}
      {sessionFile && (
        <LaunchAnalysis session={sessionFile} analysed={asked?.analysed ?? null} suggestedHost={host} onClose={() => setAsked(null)}
          title={asked ? `Analyse ${asked.what} of ${mission}` : ""}
          whenRefused={asked && (
            <Text size="sm">
              <AnchorLink to="/missions/new" search={{ from: sessionFile, analyse: mission, ...asked.builder, ...onHost }}>
                Make a mission file for this analysis
              </AnchorLink>, whose job says the allocation.
            </Text>
          )} />
      )}
    </>
  );
}
