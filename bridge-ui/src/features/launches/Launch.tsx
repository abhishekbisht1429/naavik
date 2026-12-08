/** The mission's launch: launched from the control room, its launch
 * operation as it goes (how far each upload is, the question it waits on,
 * Cancel, its log); else as the mission's events tell it: each line of what
 * it did, live while it runs, and how it ended. Nothing for a launch from
 * before missions recorded it. */

import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { useDomain, useStream } from "../../api/hooks";
import { streamUrl, type StreamBatch, type StreamedEvent } from "../../api/stream";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { at } from "../../ui/format";
import { LogLines } from "../logs/Log";
import type { Operation } from "../../api/hooks";
import { OperationLive, OperationPlan, RUNNING_REFRESH_MS } from "../operations/OperationPanel";
import { describe } from "./timeline";

/** The event types the launch's section asks its stream for. */
export const LAUNCH_TYPES = "mission.launch_*,mission.submitted";

/** The most events it keeps (the latest). */
export const KEPT_LAUNCH_EVENTS = 500;

export function foldLaunch(events: StreamedEvent[], batch: StreamBatch): StreamedEvent[] {
  const all = batch.reset ? batch.events : [...events, ...batch.events];
  return all.slice(-KEPT_LAUNCH_EVENTS);
}

/** How many of the mission's latest operations are looked at for its launch. */
const LOOKED_AT = 20;

export function LaunchProgress({ mission, launching }: { mission: string; launching: boolean }) {
  const operations = useDomain("/api/v1/operations", { params: { query: { mission, limit: LOOKED_AT } } }, {
    // Read again while it launches, as the mission or its launch operation says.
    refetchInterval: (query) => (launching || query.state.data?.items.some((operation) =>
      operation.kind === "launch" && operation.state === "running") ? RUNNING_REFRESH_MS * 2 : false),
  });
  const launched = operations.data?.items.find((operation) => operation.kind === "launch");
  return launched
    ? <LaunchOperation launched={launched} launching={launching} />
    : <LaunchEvents mission={mission} launching={launching} />;
}

/** A launch from the control room: its operation, live; its log and its
 * plan (what it was asked to do) fold. */
function LaunchOperation({ launched, launching }: { launched: Operation; launching: boolean }) {
  const [asked, setAsked] = useState<boolean | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const open = asked ?? (launching || launched.state === "running");
  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Button variant="subtle" size="compact-xs" aria-expanded={open} onClick={() => setAsked(!open)}>
          {open ? "Hide launch log" : "Show launch log"}
        </Button>
        <Button variant="subtle" size="compact-xs" aria-expanded={planOpen} onClick={() => setPlanOpen(!planOpen)}>
          {planOpen ? "Hide launch plan" : "Show launch plan"}
        </Button>
      </Group>
      {planOpen && <OperationPlan summary={launched.summary} />}
      <OperationLive operation={launched.operation} title="Launch log" showLog={open} />
    </Stack>
  );
}

function LaunchEvents({ mission, launching }: { mission: string; launching: boolean }) {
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
