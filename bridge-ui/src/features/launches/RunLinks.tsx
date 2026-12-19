/** A run's links on its launch's tree (after its name): its star, and its experiment page, which says on hover how
 * the run stands as the launch's status has it: its state and attempt, why it waits or how it failed, its tags. */

import { Group, Stack, Text, Tooltip } from "@mantine/core";

import type { Model } from "../../api/models";
import { ActionGlyph } from "../../ui/actionIcons";
import { ActionIconLink } from "../../ui/links";
import { StarToggle, TagBadges } from "../annotations/Annotations";

type ExperimentState = Model<"ExperimentState">;

/** The width the links take on a row (px). */
export const RUN_LINKS_WIDTH = 48;
/** At most this much of a run's detail is said on hover (an error can be long; its page has it whole). */
const DETAIL_MOST = 400;

export function RunLinks({ mission, run, state }: { mission: string; run: string; state?: ExperimentState }) {
  return (
    <Group gap={2} wrap="nowrap">
      <StarToggle target={{ mission, experiment: run }} size="sm" />
      <Tooltip multiline maw={460} label={<RunStanding mission={mission} run={run} state={state} />}>
        <ActionIconLink to="/launches/$launch/experiments/$" params={{ launch: mission, _splat: run }} variant="subtle" size="sm"
          aria-label={`Open experiment ${run}`}>
          <ActionGlyph action="open" />
        </ActionIconLink>
      </Tooltip>
    </Group>
  );
}

/** How a run stands, said on hover. */
function RunStanding({ mission, run, state }: { mission: string; run: string; state?: ExperimentState }) {
  const detail = state ? (state.waiting ?? state.detail) : "";
  return (
    <Stack gap={2}>
      <Text size="xs" ff="monospace">{run}</Text>
      {state && <Text size="xs">{state.state}, attempt {state.attempt}</Text>}
      {detail && (
        <Text size="xs" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {detail.length > DETAIL_MOST ? `${detail.slice(0, DETAIL_MOST - 1)}…` : detail}
        </Text>
      )}
      <TagBadges target={{ mission, experiment: run }} />
    </Stack>
  );
}
