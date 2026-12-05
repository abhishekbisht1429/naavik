/** The mission's launch, as its events tell it: each line of what it did,
 * live while it runs, and how it ended. Nothing for a launch from before
 * missions recorded it. */

import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { useStream } from "../../api/hooks";
import { streamUrl, type StreamBatch, type StreamedEvent } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { at } from "../../ui/format";
import { LogLines } from "../logs/Log";
import { describe } from "./timeline";

/** The event types the launch's section asks its stream for. */
export const LAUNCH_TYPES = "mission.launch_*,mission.submitted";

/** The most events it keeps (the latest). */
export const KEPT_LAUNCH_EVENTS = 500;

export function foldLaunch(events: StreamedEvent[], batch: StreamBatch): StreamedEvent[] {
  const all = batch.reset ? batch.events : [...events, ...batch.events];
  return all.slice(-KEPT_LAUNCH_EVENTS);
}

export function MissionLaunch({ mission, launching }: { mission: string; launching: boolean }) {
  const url = streamUrl("/api/v1/missions/{mission}/events", { path: { mission }, query: { types: LAUNCH_TYPES } });
  const launch = useStream(url, foldLaunch, []);
  /** Open while it launches and folded after, unless it was asked otherwise. */
  const [asked, setAsked] = useState<boolean | null>(null);
  const open = asked ?? launching;
  const lines = launch.state.filter((event) => event.type === "mission.launch_progress" || event.type === "mission.submitted");
  const ended = launch.state.find((event) => event.type === "mission.launch_ended");
  if (launch.error) return <ErrorPanel error={launch.error} title="Its launch could not be read" />;
  if (lines.length === 0 && !ended) {
    return <Text size="sm" c="dimmed">{launching ? "Waiting for launch output" : "No launch log recorded"}</Text>;
  }
  return (
    <Stack gap="xs">
      <Group gap="xs">
        {ended && (
          <Text size="sm" c="dimmed">
            ended {at(ended.time)}: {String(ended.data.status)}
          </Text>
        )}
        <Button variant="subtle" size="compact-xs" aria-expanded={open} onClick={() => setAsked(!open)}>
          {open ? "Hide launch log" : "Show launch log"}
        </Button>
      </Group>
      {open && (
        <Stack gap={2}>
          <LogLines entries={lines.map((line) => ({
            key: `${line.epoch}:${line.seq}`,
            text: line.type === "mission.launch_progress" ? String(line.data.text ?? "") : describe(line),
            time: at(line.time),
          }))} />
          {typeof ended?.data.error === "string" && (
            <Alert color="red" title="The launch ended with">
              <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>{ended.data.error}</Text>
            </Alert>
          )}
          {launch.dropped && (
            <Text size="xs" c="yellow">
              connection lost, reconnecting…
            </Text>
          )}
        </Stack>
      )}
    </Stack>
  );
}
