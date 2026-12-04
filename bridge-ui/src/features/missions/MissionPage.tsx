/** One mission: where it went and how it stands, its experiments and setup
 * steps (refreshed while any is queued or running), and its own events. */

import { Accordion, ActionIcon, Alert, Box, Button, Group, Modal, Stack, Text, Timeline, Title, Tooltip } from "@mantine/core";
import { IconActivity, IconCheck, IconClock, IconLoader2, IconMinus, IconX } from "@tabler/icons-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl, type StreamedEvent } from "../../api/stream";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { comparisonSearch } from "../comparisons/search";
import { Loading } from "../../ui/Loading";
import { AnnotationBar, StarToggle, TagBadges } from "../annotations/Annotations";
import { MissionChain } from "./Chain";
import { MissionCheckpoints } from "./Checkpoints";
import { ExtendForm } from "./Extend";
import { Output } from "../experiments/stages";
import { MissionLaunch } from "./Launch";
import { MissionFailures } from "./Failures";
import { NotifyToggle } from "./notifications";
import { MissionUsage } from "./Usage";
import { OperationAction } from "../operations/OperationAction";
import { OperationsTable } from "../operations/OperationsPage";
import { StateBadge } from "../../ui/StateBadge";
import { hasExperimentError, missionPhases, type PhaseStatus } from "./phases";
import { isActive, isRunning, launching, useMissionStatus } from "./status";
import { describe, foldTimeline, TIMELINE_TYPES } from "./timeline";

type Experiment = Model<"ExperimentState">;

function experimentColumns(mission: string) {
  const column = columnsOf<Experiment>();
  return [
    column.display({
      id: "star",
      header: "",
      cell: (cell) => <StarToggle target={{ mission, experiment: cell.row.original.name }} />,
    }),
    column.accessor("name", {
      header: "Experiment",
      cell: (cell) => (
        <AnchorLink
          to="/missions/$mission/experiments/$"
          params={{ mission, _splat: cell.getValue() }}
          ff="monospace"
          size="sm"
        >
          {cell.getValue()}
        </AnchorLink>
      ),
    }),
    column.accessor("values", { header: "Values", enableSorting: false }),
    column.display({
      id: "tags",
      header: "Tags",
      cell: (cell) => <TagBadges target={{ mission, experiment: cell.row.original.name }} />,
    }),
    column.accessor("state", { header: "State", cell: (cell) => <StateBadge state={cell.getValue()} /> }),
    column.accessor("attempt", { header: "Attempt" }),
    column.accessor((row) => row.waiting ?? row.detail, {
      id: "detail", header: "Detail", enableSorting: false,
      cell: ({ getValue }) => <ExperimentDetail detail={getValue()} />,
    }),
  ];
}

function ExperimentDetail({ detail }: { detail: string }) {
  if (detail.length <= 120) return <Text size="sm" style={{ overflowWrap: "anywhere" }}>{detail}</Text>;
  return (
    <Box component="details" maw={520}>
      <Box component="summary" style={{ cursor: "pointer", overflowWrap: "anywhere" }}>
        {detail.slice(0, 117)}…
      </Box>
      <Text size="sm" mt={4} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{detail}</Text>
    </Box>
  );
}

function MissionSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Accordion.Item value={title}>
      <Accordion.Control>{title}</Accordion.Control>
      <Accordion.Panel>{children}</Accordion.Panel>
    </Accordion.Item>
  );
}

const stepColumn = columnsOf<Experiment>();
const stepColumns = (shown: string | null, onShow: (step: string | null) => void) => [
  stepColumn.accessor("name", { header: "Step" }),
  stepColumn.accessor("state", { header: "State", cell: (cell) => <StateBadge state={cell.getValue()} /> }),
  stepColumn.accessor((row) => row.waiting ?? row.detail, { id: "detail", header: "Detail", enableSorting: false }),
  stepColumn.display({
    id: "output",
    header: "Output",
    cell: (cell) => {
      const { name, log } = cell.row.original;
      if (!log) return "";
      return (
        <Button variant="light" size="compact-xs" aria-expanded={shown === name} aria-label={`Output of ${name}`}
          onClick={() => onShow(shown === name ? null : name)}>
          {shown === name ? "Hide" : "Show"}
        </Button>
      );
    },
  }),
];

/** The setup steps, each with its output (live while it runs). */
function Steps({ mission, steps, openSetup }: { mission: string; steps: Experiment[]; openSetup?: string }) {
  const [shown, setShown] = useState<string | null>(openSetup ?? null);
  useEffect(() => {
    if (openSetup) setShown(openSetup);
  }, [openSetup]);
  const selected = steps.find((step) => step.name === shown);
  return (
    <>
      <DataTable rows={steps} columns={stepColumns(selected?.log ? selected.name : null, setShown)} rowKey={(row) => row.name} label="Setup steps" />
      {selected && (
        <Stack gap="xs">
          <Title order={5}>Setup log · {selected.name}</Title>
          {selected.log
            ? <Output key={selected.name} mission={mission} name={selected.name} attempts={[]} setup />
            : <Text size="sm" c="dimmed">No log recorded for this step.</Text>}
        </Stack>
      )}
    </>
  );
}

const phaseTitles = { launch: "Launch", setup: "Setup", run: "Experiment Run" } as const;
type Phase = keyof typeof phaseTitles;

function eventPhase(event: StreamedEvent): Phase {
  return event.type === "mission.submitted" || event.type.startsWith("mission.launch_") ? "launch" : "run";
}

function MissionTimeline({ mission, phases, goTo }: {
  mission: string; phases: Record<Phase, PhaseStatus>; goTo: (phase: Phase) => void;
}) {
  const url = streamUrl("/api/v1/missions/{mission}/events", { path: { mission }, query: { types: TIMELINE_TYPES } });
  const timeline = useStream(url, foldTimeline, []);
  const live = (["launch", "setup", "run"] as const).filter((phase) => phases[phase].tone === "running");
  const runningLabels = { launch: "Launch in progress", setup: "Setup running", run: "Experiments running" };
  const bullet = (label: string, phase: Phase, icon: ReactNode) => (
    <ActionIcon size={28} variant="light" radius="xl" aria-label={`${label}. Go to ${phaseTitles[phase]}`}
      onClick={() => goTo(phase)}>
      {icon}
    </ActionIcon>
  );
  return (
    <Stack gap="xs">
      <Title order={4}>Events</Title>
      {timeline.error && <ErrorPanel error={timeline.error} title="Events could not be read" />}
      {timeline.state.length + live.length === 0 && !timeline.error && <Text size="sm" c="dimmed">No events yet</Text>}
      <Timeline active={timeline.state.length + live.length - 1} bulletSize={30} lineWidth={2}>
        {timeline.state.map((event) => {
          const phase = eventPhase(event);
          const title = describe(event);
          const icon = phase === "launch" ? <ActionGlyph action="launch" />
            : event.type.startsWith("mission.cancel_") ? <ActionGlyph action="cancel" />
            : event.type === "mission.experiments_ended" ? <IconCheck size={14} aria-hidden />
            : <ActionGlyph action="resume" />;
          return (
            <Timeline.Item key={`${event.epoch}:${event.seq}`} title={title} bullet={bullet(title, phase, icon)}>
              <Tooltip label={at(event.time)}>
                <Text size="xs" c="dimmed" w="fit-content">{ago(event.time)}</Text>
              </Tooltip>
            </Timeline.Item>
          );
        })}
        {live.map((phase) => (
          <Timeline.Item key={phase} title={runningLabels[phase]} bullet={bullet(runningLabels[phase], phase,
            phase === "launch" ? <ActionGlyph action="launch" /> : phase === "setup"
              ? <ActionGlyph action="settings" /> : <IconActivity size={14} aria-hidden />)}>
            <Text size="xs" c="dimmed">Live status</Text>
          </Timeline.Item>
        ))}
      </Timeline>
    </Stack>
  );
}

const statusStyles = {
  done: [IconCheck, "green"],
  failed: [IconX, "red"],
  pending: [IconClock, "yellow"],
  running: [IconLoader2, "orange"],
  neutral: [IconMinus, "gray"],
} as const;

function MissionPhase({ phase, status, children }: { phase: Phase; status: PhaseStatus; children: ReactNode }) {
  const heading = useId();
  const [Icon, color] = statusStyles[status.tone];
  return (
    <Stack component="section" data-mission-phase={phase} aria-labelledby={heading} tabIndex={-1} gap="xs">
      <Group gap="sm">
        <Title id={heading} order={4}>{phaseTitles[phase]}</Title>
        <Group gap={4} style={{ color: `var(--mantine-color-${color}-text)` }}>
          <Icon size={16} aria-hidden className={status.tone === "running" ? "log-stage-spinner" : undefined} />
          <Text size="sm" fw={600}>{status.label}</Text>
        </Group>
      </Group>
      {children}
    </Stack>
  );
}

function MissionDetail({ mission, data, openSetup }: { mission: string; data: Model<"MissionStatus">; openSetup?: string }) {
  const content = useRef<HTMLDivElement>(null);
  const [annotations, setAnnotations] = useState(false);
  const phases = missionPhases(data);
  const active = launching(data.mission) || [...data.steps, ...data.experiments].some(isActive);
  const goTo = (phase: Phase) => {
    const section = content.current?.querySelector<HTMLElement>(`[data-mission-phase="${phase}"]`);
    section?.focus({ preventScroll: true });
    section?.scrollIntoView?.({ block: "start" });
  };
  useEffect(() => {
    if (openSetup) goTo("setup");
  }, [openSetup]);
  const running = data.experiments.filter(isRunning).length;
  const counts = [`${data.experiments.length} total`, running ? `${running} running` : null].filter(Boolean).join(" · ");
  return (
    <Stack ref={content}>
      <Stack gap="xs">
        <Group gap="sm" align="baseline">
          <Title order={3} ff="monospace" style={{ overflowWrap: "anywhere" }}>Mission: {data.mission.mission}</Title>
          <StateBadge state={data.mission.state ?? data.mission.status} />
        </Group>
        <Text size="sm" c="dimmed">
          on <b>{data.host.name}</b> ({data.host.transport}) · launched {ago(data.mission.created)} ·{" "}
          {data.mission.attempts.length} attempt{data.mission.attempts.length === 1 ? "" : "s"}
          {data.mission.description ? ` · ${data.mission.description}` : ""}
        </Text>
        <Group gap="xs">
          <OperationAction kind="resume" request={{ mission }} label="Resume" size="xs" variant={active ? "light" : "filled"} />
          <OperationAction kind="fetch" request={{ mission }} label="Fetch" size="xs" variant={active ? "filled" : "light"} />
          <NotifyToggle mission={mission} />
        </Group>
        <Box component="details" w="fit-content">
          <Box component="summary" style={{ cursor: "pointer" }}>More actions</Box>
          <Group gap="xs" py="xs">
            <OperationAction kind="resume" request={{ mission, restart: true }} label="Resume or restart" size="xs" />
            <ExtendForm mission={mission} experiments={data.experiments} />
            <ButtonLink to="/comparisons" search={comparisonSearch({ mission })} variant="light" size="xs" leftSection={<ActionGlyph action="compare" />}>
              Compare sessions
            </ButtonLink>
            <OperationAction kind="cancel" request={{ mission }} label="Cancel" color="red" size="xs" />
            <Button variant="light" size="xs" onClick={() => setAnnotations(true)}>Edit mission annotations</Button>
          </Group>
        </Box>
      </Stack>
      <MissionTimeline mission={mission} phases={phases} goTo={goTo} />
      <MissionPhase phase="launch" status={phases.launch}>
        {data.mission.launch_notice && (
          <Alert color={data.mission.state === "submit_interrupted" ? "red" : "orange"}
            title={data.mission.state === "submit_interrupted" ? "Its launch was interrupted" : "Its launch may have been interrupted"}>
            <Text size="sm" style={{ whiteSpace: "pre-line" }}>{data.mission.launch_notice}</Text>
          </Alert>
        )}
        {(data.problem ?? data.mission.error) && (
          <Alert color="red" title="The mission says">
            {data.problem ?? data.mission.error}
          </Alert>
        )}
        {data.warnings.map((warning) => (
          <Text key={warning} size="sm" c="yellow">
            {warning}
          </Text>
        ))}
        <MissionLaunch mission={mission} launching={launching(data.mission)} />
      </MissionPhase>
      <MissionPhase phase="setup" status={phases.setup}>
        {data.steps.length > 0
          ? <Steps key={openSetup} mission={mission} steps={data.steps} openSetup={openSetup} />
          : <Text size="sm" c="dimmed">No setup steps reported</Text>}
      </MissionPhase>
      <MissionPhase phase="run" status={phases.run}>
        <Text size="sm" c="dimmed">{counts}</Text>
        <DataTable rows={data.experiments} columns={experimentColumns(mission)} rowKey={(row) => row.name} label="Experiments" />
        {data.experiments.some(hasExperimentError) && <MissionFailures mission={mission} />}
      </MissionPhase>
      <Accordion multiple variant="separated" transitionDuration={0}>
        <MissionSection title="Usage"><MissionUsage mission={mission} /></MissionSection>
        <MissionSection title="Checkpoints"><MissionCheckpoints mission={mission} host={data.mission.launched_with_host} /></MissionSection>
        <MissionSection title="Action history"><OperationsTable mission={mission} /></MissionSection>
        <MissionChain mission={mission} />
      </Accordion>
      <Modal opened={annotations} onClose={() => setAnnotations(false)} title="Mission annotations"
        closeButtonProps={{ "aria-label": "Close mission annotations" }}>
        <AnnotationBar target={{ mission }} />
      </Modal>
    </Stack>
  );
}

export function MissionPage({ mission, openSetup }: { mission: string; openSetup?: string }) {
  const status = useMissionStatus(mission);
  return (
    <Loading query={status}>
      {(data) => <MissionDetail mission={mission} data={data} openSetup={openSetup} />}
    </Loading>
  );
}
