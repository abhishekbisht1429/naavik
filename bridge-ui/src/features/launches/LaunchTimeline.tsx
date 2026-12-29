import { Stack, Text, Title, UnstyledButton } from "@mantine/core";
import { IconActivity } from "@tabler/icons-react";
import { useId } from "react";

import { actionIcons } from "../../ui/actionIcons";
import { lineTones, PHASES, phaseTitles, type Phase, type PhaseStatus } from "./phases";
import "./LaunchTimeline.css";

const phaseIcons = { launch: actionIcons.launch, setup: actionIcons.settings, run: IconActivity };

export function LaunchTimeline({ phases, goTo }: {
  phases: Record<Phase, PhaseStatus>;
  goTo: (phase: Phase) => void;
}) {
  const heading = useId();
  const lines = lineTones(phases);
  return (
    <Stack component="section" aria-labelledby={heading} gap="xs">
      <Title id={heading} order={4}>Events</Title>
      <ol className="mission-timeline" role="list" aria-label="Mission lifecycle">
        {PHASES.map((phase) => {
          const status = phases[phase];
          const title = phaseTitles[phase];
          const Icon = phaseIcons[phase];
          return (
            <li key={phase} className="mission-timeline-phase mission-stage-status" data-tone={status.tone}
              data-line-tone={lines[phase]}>
              <UnstyledButton type="button" className="mission-timeline-link" onClick={() => goTo(phase)}
                aria-label={`Go to ${title}, ${status.label}`}>
                <span className="mission-timeline-ring"><Icon size={17} stroke={2} aria-hidden /></span>
                <Text span size="sm" fw={600}>{title}</Text>
                <Text span size="sm" className="mission-timeline-status">{status.label}</Text>
              </UnstyledButton>
            </li>
          );
        })}
      </ol>
    </Stack>
  );
}
