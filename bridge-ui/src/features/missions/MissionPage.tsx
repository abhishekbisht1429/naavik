/** One mission: where it went and how it stands, its experiments and setup
 * steps (refreshed while any is queued or running), and its own events. */

import { Accordion, Alert, Box, Button, Group, Modal, Stack, Text, Title } from "@mantine/core";
import { IconCheck, IconClock, IconLoader2, IconMinus, IconX } from "@tabler/icons-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { ActionGlyph, actionIcons } from "../../ui/actionIcons";
import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { ago } from "../../ui/format";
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
import { MissionRunEvents } from "./RunEvents";
import { MissionTimeline } from "./MissionTimeline";
import { NotifyToggle } from "./notifications";
import { MissionUsage } from "./Usage";
import { OperationAction } from "../operations/OperationAction";
import { OperationsTable } from "../operations/OperationsPage";
import { StateBadge } from "../../ui/StateBadge";
import { hasExperimentError, missionPhases, phaseTitles, type Phase, type PhaseStatus } from "./phases";
import { isActive, isRunning, launching, useMissionStatus } from "./status";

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

const setupWait = new Map([
  ["priority", "Waiting for scheduling priority"],
  ["resources", "Waiting for resources"],
  ["dependency", "Waiting for a prerequisite"],
  ["held", "Waiting for release"],
  ["gpus", "Waiting for GPUs"],
  ["limit", "Waiting on a scheduler limit"],
  ["other", "Waiting on the scheduler"],
]);
const stepColumn = columnsOf<Experiment>();
const stepColumns = (shown: string | null, onShow: (step: string | null) => void) => [
  stepColumn.accessor("name", { header: "Step" }),
  stepColumn.accessor("location", {
    header: "Location",
    cell: ({ getValue }) => {
      const location = getValue();
      return location === "login" ? "Login node" : location === "job" ? "Scheduled job" : location;
    },
  }),
  stepColumn.accessor("state", {
    header: "State",
    cell: ({ getValue, row: { original } }) => {
      const reason = original.waiting_for && setupWait.get(original.waiting_for);
      return (
        <Stack gap={4}>
          <StateBadge state={getValue()} />
          {reason && <Text size="xs" c="dimmed">{reason}</Text>}
        </Stack>
      );
    },
  }),
  stepColumn.accessor((row) => row.detail || row.waiting, { id: "detail", header: "Detail", enableSorting: false }),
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

const statusStyles = {
  done: [IconCheck, "green"],
  failed: [IconX, "red"],
  stopped: [actionIcons.cancel, "orange"],
  pending: [IconClock, "gray"],
  running: [IconLoader2, "yellow"],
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
      <MissionTimeline phases={phases} goTo={goTo} />
      <MissionPhase phase="launch" status={phases.launch}>
        {data.mission.launch_notice && (
          <Alert color="orange"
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
        <MissionRunEvents mission={mission} />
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
