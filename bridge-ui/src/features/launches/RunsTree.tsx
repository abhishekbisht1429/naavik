/** The tree of launches' runs (`ExperimentTree`) with what is told of them (`useRunsTold`): the settings of the runs
 * they started from as columns and, `scored`, each run's score, the outcome it is of chosen over the tree. */

import { Group, Stack, Text } from "@mantine/core";
import type { ComponentProps } from "react";

import { FetchMetrics } from "../comparisons/FetchMetrics";
import { OutcomePicker } from "../comparisons/overview/OutcomePicker";
import { plural } from "../missions/describe";
import { ExperimentTree } from "./ExperimentTree";
import { type Outcome, useRunsTold } from "./runsTold";

export function RunsTree({ runs, scored = false, file = null, ...tree }: Omit<ComponentProps<typeof ExperimentTree>, "offered" | "scores"> & {
  /** The runs' scores in a column beside their status. */
  scored?: boolean;
  /** The mission file its launch was launched from, where the page knows it: the outcome is chosen for all of it. */
  file?: string | null;
}) {
  const told = useRunsTold(runs, { scored, file });
  return (
    <Stack gap={6}>
      {told.outcome && <OutcomeLine outcome={told.outcome} />}
      <ExperimentTree {...tree} runs={told.runs} offered={told.offered} scores={told.scores ?? undefined} />
    </Stack>
  );
}

/** Over the tree: what its runs are scored by, to choose, and the launches whose metrics are elsewhere, to fetch. */
function OutcomeLine({ outcome: { overview, asked, onAsk, numbers, refused } }: { outcome: Outcome }) {
  const elsewhere = overview.launches.filter((launch) => !launch.here).map((launch) => launch.launch);
  return (
    <Group gap="xs" justify="flex-end" wrap="wrap">
      {refused && <Text size="xs" c="dimmed">The outcome chosen for this mission cannot be read from these runs:</Text>}
      {elsewhere.length > 0 && (
        <>
          <Text size="xs" c="dimmed">{elsewhere.length === 1 ? "Its" : `${plural(elsewhere.length, "launch", "launches")}'`} metrics are on the machine it ran on.</Text>
          {elsewhere.map((launch) => <FetchMetrics key={launch} mission={launch} label="Fetch its metrics" inPlace size="compact-xs" />)}
        </>
      )}
      {(overview.outcome !== null || overview.analysis_entries.length > 0 || elsewhere.length === 0) && (
        <OutcomePicker overview={overview} asked={asked} onAsk={onAsk} launchNumbers={numbers} onPage
          follows="The score column follows it, here and wherever this mission's runs are scored." />
      )}
    </Group>
  );
}
