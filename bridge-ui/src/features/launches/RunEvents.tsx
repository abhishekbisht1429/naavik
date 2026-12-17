/** A launch's run history, shown first in its run phase, apart from the run tree and its
 * analyses: the run's events (experiments ended, attempts started, cancels) and, when any
 * experiment failed, its common errors. */

import { Box, Stack, Title } from "@mantine/core";
import { useId } from "react";

import { useStream } from "../../api/hooks";
import { streamUrl } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { at } from "../../ui/format";
import { LogLines } from "../logs/Log";
import { LaunchFailures } from "./Failures";
import { describe, foldTimeline, RUN_EVENT_TYPES } from "./timeline";

export function LaunchRunHistory({ mission, failed }: { mission: string; failed: boolean }) {
  const heading = useId();
  const url = streamUrl("/api/v1/missions/{mission}/events", { path: { mission }, query: { types: RUN_EVENT_TYPES } });
  const events = useStream(url, foldTimeline, []);
  const error = events.error && events.error.code !== "not_found" ? events.error : null;
  if (!events.state.length && !error && !failed) return null;
  return (
    <Stack component="section" gap="xs" aria-labelledby={heading}>
      <Title id={heading} order={4}>Run history</Title>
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
