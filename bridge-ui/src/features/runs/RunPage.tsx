/** One run, a mission's or one of this machine's registry: its summary, problems, record, ranks, config,
 * checkpoints and events. */

import type { ReactNode } from "react";

import { Alert, Group, Stack, Tabs, Text, Title } from "@mantine/core";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { at } from "../../ui/format";
import { BackLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { StateBadge } from "../../ui/StateBadge";
import { TextBlock } from "../../ui/TextBlock";
import { AnnotationBar } from "../annotations/Annotations";
import { InMission } from "../missions/overview/InMission";
import { RecordFields } from "./RecordFields";
import { launchOf } from "./launch";

const checkpointColumn = columnsOf<Model<"RunCheckpoint">>();
const checkpointColumns = [
  checkpointColumn.accessor("iteration", { header: "Iteration" }),
  checkpointColumn.accessor("path", { header: "Path", enableSorting: false }),
];

export function RunPage({ run }: { run: string }) {
  const detail = useDomain("/api/v1/runs/{run}", { params: { path: { run } } });
  return <Loading query={detail}>{(data) => <RunRecord data={data} head={<AnnotationBar target={{ run }} />} />}</Loading>;
}

/** A run of a mission, read on its host. It is annotated through its experiment. */
export function MissionRunPage({ mission, run }: { mission: string; run: string }) {
  const detail = useDomain("/api/v1/missions/{mission}/runs/{run}", { params: { path: { mission, run } } });
  return (
    <Loading query={detail}>
      {(data) => {
        const { task } = launchOf(data.summary);
        return (
          <RunRecord
            data={data}
            head={
              task ? (
                <Stack gap={4}>
                  <BackLink to="/launches/$launch/experiments/$" params={{ launch: mission, _splat: task }}>
                    Back to experiment {task}
                  </BackLink>
                  <InMission launch={mission} experiment={task} />
                </Stack>
              ) : (
                <BackLink to="/launches/$launch" params={{ launch: mission }}>Back to launch {mission}</BackLink>
              )
            }
          />
        );
      }}
    </Loading>
  );
}

function RunRecord({ data, head }: { data: Model<"RunDetail">; head: ReactNode }) {
  return (
        <Stack>
          {head}
          <Group justify="space-between">
            <Title order={3} ff="monospace">
              {data.summary.run_id}
            </Title>
            <StateBadge state={data.summary.state} />
          </Group>
          <Text size="sm" c="dimmed">
            started {at(data.summary.started)}
            {data.summary.host && <> on {data.summary.host}</>}
          </Text>
          {data.problems.map((problem) => (
            <Alert key={problem} color="yellow">
              {problem}
            </Alert>
          ))}
          <Tabs defaultValue="record" keepMounted={false}>
            <Tabs.List>
              <Tabs.Tab value="record">Record</Tabs.Tab>
              <Tabs.Tab value="config">Config</Tabs.Tab>
              <Tabs.Tab value="ranks">Ranks ({Object.keys(data.ranks).length})</Tabs.Tab>
              <Tabs.Tab value="checkpoints">Checkpoints ({data.checkpoints.length})</Tabs.Tab>
              <Tabs.Tab value="events">Events ({data.events.length})</Tabs.Tab>
              <Tabs.Tab value="launch">Code and launch</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="record" pt="sm">
              <RecordFields record={data.record} />
            </Tabs.Panel>
            <Tabs.Panel value="config" pt="sm">
              <TextBlock value={data.config} empty="no config stored with this run" />
            </Tabs.Panel>
            <Tabs.Panel value="ranks" pt="sm">
              <TextBlock value={data.ranks} />
            </Tabs.Panel>
            <Tabs.Panel value="checkpoints" pt="sm">
              <DataTable
                rows={data.checkpoints}
                columns={checkpointColumns}
                rowKey={(row) => row.path}
                label="Checkpoints"
                empty="no checkpoints"
              />
            </Tabs.Panel>
            <Tabs.Panel value="events" pt="sm">
              <TextBlock value={data.events} />
            </Tabs.Panel>
            <Tabs.Panel value="launch" pt="sm">
              <Stack>
                <TextBlock value={data.summary.code} empty="Code not recorded" />
                <TextBlock value={data.summary.launch} />
              </Stack>
            </Tabs.Panel>
          </Tabs>
        </Stack>
  );
}
