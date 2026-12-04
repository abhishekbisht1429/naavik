/** One mission: where it went and how it stands, its experiments and setup
 * steps (refreshed while any is queued or running), and its own events. */

import { Accordion, Alert, Box, Button, Group, Stack, Text, Timeline, Title, Tooltip } from "@mantine/core";

import { type ReactNode, useState } from "react";

import { useStream } from "../../api/hooks";
import type { Model } from "../../api/models";
import { streamUrl } from "../../api/stream";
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
import { isActive, launching, useMissionStatus } from "./status";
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
function Steps({ mission, steps }: { mission: string; steps: Experiment[] }) {
  const [shown, setShown] = useState<string | null>(null);
  return (
    <>
      <Title order={4}>Setup steps</Title>
      <DataTable rows={steps} columns={stepColumns(shown, setShown)} rowKey={(row) => row.name} label="Setup steps" />
      {shown !== null && <Output key={shown} mission={mission} name={shown} attempts={[]} setup />}
    </>
  );
}

function MissionTimeline({ mission }: { mission: string }) {
  const url = streamUrl("/api/v1/missions/{mission}/events", { path: { mission }, query: { types: TIMELINE_TYPES } });
  const timeline = useStream(url, foldTimeline, []);
  if (timeline.error) return <ErrorPanel error={timeline.error} title="Events could not be read" />;
  if (timeline.state.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        no events yet
      </Text>
    );
  }
  return (
    <Timeline active={timeline.state.length} bulletSize={12} lineWidth={2}>
      {timeline.state.map((event) => (
        <Timeline.Item key={`${event.epoch}:${event.seq}`} title={describe(event)}>
          <Tooltip label={at(event.time)}>
            <Text size="xs" c="dimmed" w="fit-content">
              {ago(event.time)}
            </Text>
          </Tooltip>
        </Timeline.Item>
      ))}
    </Timeline>
  );
}

export function MissionPage({ mission }: { mission: string }) {
  const status = useMissionStatus(mission);
  return (
    <Loading query={status}>
      {(data) => {
        const active = launching(data.mission) || [...data.steps, ...data.experiments].some(isActive);
        return <Stack>
          <Stack gap="xs">
            <Group gap="sm" align="baseline">
              <Title order={3} ff="monospace" style={{ overflowWrap: "anywhere" }}>{data.mission.mission}</Title>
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
                <ButtonLink to="/comparisons" search={comparisonSearch({ mission })} variant="light" size="xs">
                  Compare sessions
                </ButtonLink>
                <OperationAction kind="cancel" request={{ mission }} label="Cancel" color="red" size="xs" />
              </Group>
            </Box>
          </Stack>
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
          {data.steps.length > 0 && <Steps mission={mission} steps={data.steps} />}
          <Group gap="xs">
            <Title order={4}>Experiments</Title>
            {data.experiments.length > 0 && <Text size="sm" c="dimmed">{data.experiments.length} total</Text>}
          </Group>
          <DataTable rows={data.experiments} columns={experimentColumns(mission)} rowKey={(row) => row.name} label="Experiments" />
          <Accordion multiple variant="separated">
            <MissionSection title="Tags and note"><AnnotationBar target={{ mission }} /></MissionSection>
            <MissionSection title="Usage"><MissionUsage mission={mission} /></MissionSection>
            <MissionSection title="Failures"><MissionFailures mission={mission} /></MissionSection>
            <MissionSection title="Checkpoints"><MissionCheckpoints mission={mission} host={data.mission.launched_with_host} /></MissionSection>
            <MissionSection title="Events"><MissionTimeline mission={mission} /></MissionSection>
            <MissionSection title="Operations"><OperationsTable mission={mission} /></MissionSection>
          </Accordion>
          <MissionChain mission={mission} />
        </Stack>;
      }}
    </Loading>
  );
}
