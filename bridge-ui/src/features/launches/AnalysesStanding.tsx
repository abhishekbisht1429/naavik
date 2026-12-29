/** Where an analysis launch's analyses of a training launch stand, under the tree of the runs they read: how many
 * there are and how many in each state, each failed one named with the way to its log, and every one with its
 * state and its page, unfolded. `RunsBox`: the frame the tree and this line are in. */

import { Group, Stack, Text, Title } from "@mantine/core";
import type { ReactNode } from "react";

import { AnchorLink } from "../../ui/links";
import { StateBadge, stateLabel } from "../../ui/StateBadge";
import { runPage } from "../home/pages";
import { plural } from "../missions/describe";
import { markOf, type Standing, standingAnalyses } from "./analysedTree";

/** The frame of a results' runs: "Runs", what is said beside it, and what it holds. */
export function RunsBox({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <Stack gap="xs" p="sm" style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8 }}>
      <Group justify="space-between" align="baseline">
        <Title order={5}>Runs</Title>
        {aside}
      </Group>
      {children}
    </Stack>
  );
}

/** What an analysis analysed, said short: its training run and the checkpoint's iteration. */
const placeOf = (each: { run: string; iteration: number | null }) => `${each.run} @ ${each.iteration ?? "the checkpoint chosen when it starts"}`;

export function AnalysesStanding({ standing }: { standing: Standing }) {
  const analyses = standingAnalyses(standing);
  if (analyses.length === 0) return null;
  // Each state with how many are in it, in the order the launch has them.
  const counts = new Map<string, number>();
  for (const each of analyses) counts.set(stateLabel(each.state), (counts.get(stateLabel(each.state)) ?? 0) + 1);
  const failed = analyses.filter((each) => markOf(each.state) === "failed");
  return (
    <Stack gap={4} aria-label="Where its analyses stand">
      <Text size="sm">
        {plural(analyses.length, "analysis", "analyses")}{[...counts].map(([state, count]) => ` · ${count} ${state}`).join("")}
      </Text>
      {failed.length > 0 && (
        <Stack component="ul" role="list" aria-label="Analyses that failed" gap={2} m={0} p={0} style={{ listStyle: "none" }}>
          {failed.map((each) => (
            <Group key={each.name} component="li" gap={6}>
              <Text size="xs" c="red">{stateLabel(each.state)}:</Text>
              <Text size="xs" ff="monospace">{placeOf(each)}</Text>
              <AnchorLink {...runPage(standing.mission, each.name)} size="xs" aria-label={`The log of ${each.name}`}>→ its log</AnchorLink>
            </Group>
          ))}
        </Stack>
      )}
      <details>
        <summary><Text span size="xs">Each analysis</Text></summary>
        <Stack component="ul" role="list" aria-label="Each analysis" gap={4} m={0} pt={4} p={0} style={{ listStyle: "none" }}>
          {analyses.map((each) => (
            <Group key={each.name} component="li" gap="xs" wrap="nowrap">
              <AnchorLink {...runPage(standing.mission, each.name)} underline="never" aria-label={`${each.name}: ${stateLabel(each.state)}`}
                title={each.why ?? each.name}>
                <StateBadge state={each.state} />
              </AnchorLink>
              <Text size="xs" ff="monospace">{placeOf(each)}</Text>
              <AnchorLink {...runPage(standing.mission, each.name)} size="xs" ff="monospace" c="dimmed">{each.name}</AnchorLink>
            </Group>
          ))}
        </Stack>
      </details>
    </Stack>
  );
}
