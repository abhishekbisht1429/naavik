import { Group, Stack, Text, Title, Tooltip, UnstyledButton } from "@mantine/core";
import { IconActivity } from "@tabler/icons-react";
import { useId } from "react";

import { useStream } from "../../api/hooks";
import { streamUrl, type StreamedEvent } from "../../api/stream";
import { actionIcons } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { PHASES, phaseTitles, type Phase, type PhaseStatus } from "./phases";
import { describe, foldTimeline, TIMELINE_TYPES } from "./timeline";
import "./MissionTimeline.css";

const phaseIcons = { launch: actionIcons.launch, setup: actionIcons.settings, run: IconActivity };

export function MissionTimeline({ mission, phases, goTo }: {
  mission: string;
  phases: Record<Phase, PhaseStatus>;
  goTo: (phase: Phase) => void;
}) {
  const heading = useId();
  const url = streamUrl("/api/v1/missions/{mission}/events", { path: { mission }, query: { types: TIMELINE_TYPES } });
  const timeline = useStream(url, foldTimeline, []);
  const events: Record<Phase, StreamedEvent[]> = { launch: [], setup: [], run: [] };
  for (const event of timeline.state) {
    // Submission and launch outcomes describe the handoff. Attempts and cancellation
    // requests were recorded separately from the status of the jobs themselves.
    events[event.type === "mission.submitted" || event.type === "mission.launch_ended" ? "launch" : "run"].push(event);
  }
  return (
    <Stack component="section" aria-labelledby={heading} gap="xs">
      <Title id={heading} order={4}>Events</Title>
      {timeline.error && <ErrorPanel error={timeline.error} title="Events could not be read" />}
      <ol className="mission-timeline" role="list" aria-label="Mission lifecycle">
        {PHASES.map((phase) => {
          const status = phases[phase];
          const title = phaseTitles[phase];
          const Icon = phaseIcons[phase];
          return (
            <li key={phase} className="mission-timeline-phase" data-tone={status.tone}>
              <UnstyledButton type="button" className="mission-timeline-link" onClick={() => goTo(phase)}
                aria-label={`Go to ${title}, ${status.label}`}>
                <span className="mission-timeline-ring"><Icon size={17} stroke={2} aria-hidden /></span>
                <Text span size="sm" fw={600}>{title}</Text>
                <Text span size="sm" className="mission-timeline-status">{status.label}</Text>
              </UnstyledButton>
              {events[phase].length > 0 && (
                <ul className="mission-timeline-events" role="list" aria-label={`${title} milestones`}>
                  {events[phase].map((event) => (
                    <li key={`${event.epoch}:${event.seq}`}>
                      <Group gap="xs">
                        <Text size="sm">{describe(event)}</Text>
                        <Tooltip label={at(event.time)}>
                          <Text component="time" dateTime={event.time} size="xs" c="dimmed">{ago(event.time)}</Text>
                        </Tooltip>
                      </Group>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </Stack>
  );
}
