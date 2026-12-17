/** A launch's run history, shown first in its run phase, apart from the run tree and its
 * analyses: its attempts (the launch, then each resume, retry or extension: when, from where,
 * how it went, what it ran), the run's events (experiments ended, attempts started, cancels)
 * and, when any experiment failed, its common errors. */

import { Box, List, Stack, Text, Title } from "@mantine/core";
import { useId } from "react";

import { useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { LogLines } from "../logs/Log";
import { plural } from "../missions/describe";
import { attemptKind, attemptOutcome, type LaunchAttempt, resourcesText, startedFrom } from "./attempts";
import { LaunchFailures } from "./Failures";
import { describe, foldTimeline, RUN_EVENT_TYPES } from "./timeline";

/** Where the run history is on the launch page (the header's attempt count goes there). */
export const RUN_HISTORY = "run-history";

export function LaunchRunHistory({ launch, failed }: { launch: Model<"Mission">; failed: boolean }) {
  const heading = useId();
  const mission = launch.mission;
  const url = streamUrl("/api/v1/missions/{mission}/events", { path: { mission }, query: { types: RUN_EVENT_TYPES } });
  const events = useStream(url, foldTimeline, []);
  const error = events.error && events.error.code !== "not_found" ? events.error : null;
  const resumed = launch.attempts.length > 0;
  if (!resumed && !events.state.length && !error && !failed) return null;
  return (
    <Stack component="section" gap="xs" aria-labelledby={heading} data-section={RUN_HISTORY} tabIndex={-1}>
      <Title id={heading} order={4}>Run history</Title>
      {resumed && <Attempts launch={launch} />}
      {error && <ErrorPanel error={error} title="Could not read run events" />}
      {events.state.length > 0 && (
        <Box component="details">
          <Box component="summary" style={{ cursor: "pointer" }}>Run events</Box>
          <LogLines entries={events.state.map((event) => ({
            key: `${event.epoch}:${event.seq}`, text: describe(event), time: at(event.time),
          }))} />
        </Box>
      )}
      {failed && <LaunchFailures mission={mission} />}
    </Stack>
  );
}

function Attempts({ launch }: { launch: Model<"Mission"> }) {
  const count = launch.experiment_count;
  return (
    <Stack gap={4} role="list" aria-label="Attempts">
      <Text size="sm" role="listitem">
        <b>Attempt 1</b> · launched {ago(launch.created)}{count != null ? ` · ${plural(count, "experiment")}` : ""}
      </Text>
      {launch.attempts.map((attempt) => <Attempt key={attempt.attempt} mission={launch.mission} attempt={attempt} />)}
    </Stack>
  );
}

function Attempt({ mission, attempt }: { mission: string; attempt: LaunchAttempt }) {
  const experiments = Object.entries(attempt.tasks);
  const asked = resourcesText(attempt);
  const when = attempt.created ? ` ${ago(attempt.created)}` : "";
  const from = attempt.submitted_from ? ` from ${attempt.submitted_from}` : "";
  return (
    <Box component="details" role="listitem">
      <Box component="summary" style={{ cursor: "pointer" }}>
        <Text span size="sm">
          <b>Attempt {attempt.attempt}</b> · {attemptKind(attempt)}{when}{from} · {plural(experiments.length, "experiment")} ·{" "}
          <Text span size="sm" c={attempt.status === "submitted" ? undefined : "red"}>{attemptOutcome(attempt)}</Text>
        </Text>
      </Box>
      <Stack gap={2} pl="md" py={4}>
        {attempt.error && <Text size="xs" c="red">{attempt.error}</Text>}
        {asked.map((line) => <Text key={line} size="xs" c="dimmed">Asked for {line}</Text>)}
        <List size="xs" spacing={2}>
          {experiments.map(([name, experiment]) => (
            <List.Item key={name}>
              <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: mission, _splat: name }} ff="monospace" size="xs">
                {name}
              </AnchorLink>{" "}
              <Text span size="xs" c="dimmed">{startedFrom(experiment)}</Text>
            </List.Item>
          ))}
        </List>
      </Stack>
    </Box>
  );
}
