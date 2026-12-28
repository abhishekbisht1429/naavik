/** One experiment of a mission: its state and stages, what its session says
 * now, its metrics, recorded data, session files, logs, checkpoints, attempts and records; its config,
 * fixed at launch, in a side panel. An analysis (the core's `kind`: it analyses a checkpoint) leads with what it
 * analysed and what it recorded; its log and the rest ("Run details") are each folded. */

import { Button, Drawer, Group, Stack, Tabs, Text, Title } from "@mantine/core";
import { useMemo, useState } from "react";

import { NOT_FOUND_RETRY_MS, useDomain, useStream } from "../../api/hooks";
import { streamUrl } from "../../api/stream";
import { ActionGlyph } from "../../ui/actionIcons";
import { Fold } from "../../ui/Fold";
import { AnchorLink, BackLink } from "../../ui/links";
import { InMission } from "../comparisons/overview/InMission";
import { Loading } from "../../ui/Loading";
import { StateBadge, stateLabel } from "../../ui/StateBadge";
import { TextBlock } from "../../ui/TextBlock";
import { TitledSection } from "../../ui/TitledSection";
import { hasExperimentError } from "../launches/phases";
import { isActive, RESUMABLE_STATES } from "../launches/status";
import { OperationAction } from "../operations/OperationAction";
import { REFRESH_MS } from "../launches/LaunchesPage";
import { foldLive, LIVE_TYPES, metricsByIteration, NOT_LIVE } from "./live";
import { LivePanel, LiveStages, LiveStanding } from "./LivePanel";
import { AttemptsPanel, DataPanel, LogPanel, MetricsPanel, type MetricsShown, RecordPanel } from "./panels";
import { RecordedPanel } from "./RecordedPanel";
import { stageLabel } from "./stages";
import { AnnotationBar } from "../annotations/Annotations";
import { FilesTab } from "../sessionData/FilesTab";
import { recordedNames } from "../sessionData/views";
import { launchPage } from "../home/pages";

export function ExperimentPage({ mission, experiment }: { mission: string; experiment: string }) {
  const detail = useDomain(
    "/api/v1/missions/{mission}/experiments/{experiment}",
    { params: { path: { mission, experiment } } },
    { refetchInterval: (query) => (query.state.data && isActive(query.state.data.experiment) ? REFRESH_MS : false) },
  );
  const live = useStream(
    streamUrl("/api/v1/missions/{mission}/experiments/{experiment}/events", {
      path: { mission, experiment },
      query: { types: LIVE_TYPES },
    }),
    foldLive,
    NOT_LIVE,
    detail.data && !isActive(detail.data.experiment) ? null : NOT_FOUND_RETRY_MS,
  );
  // One row per iteration: what every hook recorded there.
  const metricRows = useMemo(() => metricsByIteration(live.state.metrics), [live.state.metrics]);
  // Null until chosen: the page opens on what matters in its state.
  const [tab, setTab] = useState<string | null>(null);
  const [configShown, setConfigShown] = useState(false);
  const [metricsShown, setMetricsShown] = useState<MetricsShown>("charts");
  return (
    <Loading query={detail}>
      {(data) => {
        const row = data.experiment;
        const succeeded = row.state === "done";
        const endedUnstarted = !isActive(row) && !succeeded && live.error?.code === "not_found";
        // Said once: in the panel below when it ended before its session.
        const said = endedUnstarted ? null : (row.waiting ?? row.detail);
        const facts = [row.attempt != null && `attempt ${row.attempt}`, row.values, said].filter(Boolean);
        const noRun = row.blocked_by
          ? `Never started: ${row.blocked_by} did not complete.`
          : data.attempts.length === 0 ? "No run log yet." : null;
        // It analyses a checkpoint: what it analysed and recorded first, how its run went folded.
        const analysis = data.kind === "analysis";
        const analysed = analysis ? data.analysed : null;
        const active = isActive(row);
        const saved = live.state.saved;
        // An analysis's iterations are its data's batches: how many, and the one it is at.
        const batches = live.state.plan?.iterations ?? null;
        const at = live.state.progress?.iteration ?? null;
        const session = {
          live, retrySeconds: NOT_FOUND_RETRY_MS / 1000, ended: active ? null : [row.state, row.detail].filter(Boolean).join(": "),
          succeeded, attempt: row.attempt,
        };
        const actions = (
          <>
            <StateBadge state={row.state} />
            {hasExperimentError(row) && (
              // From its latest checkpoint, or from its config when it has none (`resume --restart`).
              <OperationAction kind="resume" request={{ mission, experiments: [row.name], restart: true }}
                label="Retry" size="compact-xs" color="orange" />
            )}
            {active && (
              // Its job alone: the launch's other experiments go on.
              <OperationAction kind="cancel" request={{ mission, experiments: [row.name] }}
                label="Cancel" size="compact-xs" color="red" />
            )}
            {RESUMABLE_STATES.has(row.state) && (data.checkpoints.length > 0 ? (
              <OperationAction kind="resume" request={{ mission, experiments: [row.name] }}
                label="Resume" size="compact-xs" />
            ) : (
              // No checkpoint to go on from: it runs again from its config (`resume --restart`).
              <OperationAction kind="resume" request={{ mission, experiments: [row.name], restart: true }}
                label="Restart" size="compact-xs" />
            ))}
            <AnnotationBar target={{ mission, experiment }} compact />
          </>
        );
        const where = (
          <>
            on <b>{data.host.name}</b>
            {facts.map((fact) => ` · ${fact}`)}
          </>
        );
        const viewConfig = (
          <Button variant="transparent" size="compact-xs" px={0} leftSection={<ActionGlyph action="viewConfig" />}
            onClick={() => setConfigShown(true)}>
            View config
          </Button>
        );
        const metrics = (
          <MetricsPanel mission={mission} experiment={experiment} rows={metricRows} metrics={live.state.metrics} saved={saved} active={active}
            shown={metricsShown} onShown={setMetricsShown} />
        );
        const recordedData = <DataPanel mission={mission} experiment={experiment} saved={saved} live={active} />;
        const log = <LogPanel mission={mission} experiment={experiment} attempts={data.attempts} noRun={noRun} />;
        const attempts = <AttemptsPanel mission={mission} experiment={experiment} checkpoints={data.checkpoints} attempts={data.attempts} />;
        const record = <RecordPanel mission={mission} detail={data} />;
        // What in an analysis's run details needs attention: they open for it by themselves.
        const nothingRecorded = endedUnstarted || (metricRows.length === 0 && saved.length === 0 && (live.ended || live.state.finished !== null));
        const attention = row.blocked_by || data.steps.some(({ step }) => hasExperimentError(step)) ? "a setup prerequisite failed"
          : hasExperimentError(row) && nothingRecorded ? "it failed before recording anything" : null;
        return (
          <Stack>
            <BackLink {...launchPage(mission)}>Back to launch {mission}</BackLink>
            <InMission launch={mission} experiment={row.name} />
            {analysis ? (
              <Stack gap={4} align="flex-start">
                <Group gap="sm">
                  <Title order={3} ff="monospace" style={{ overflowWrap: "anywhere" }}>
                    Analysis: {analysed ? `${analysed.experiment}${analysed.iteration !== null ? ` at iteration ${analysed.iteration}` : ""}` : row.name}
                  </Title>
                  {actions}
                </Group>
                {analysed && <Text size="sm" ff="monospace" aria-label="Its own name">{row.name}</Text>}
                <Text size="sm" c="dimmed">
                  {analysed && (
                    <>of <AnchorLink {...launchPage(analysed.mission)} size="sm" ff="monospace" aria-label={`Analysed launch ${analysed.mission}`}>{analysed.mission}</AnchorLink> · </>
                  )}
                  launch <AnchorLink {...launchPage(mission)} size="sm" ff="monospace" aria-label={`Its launch ${mission}`}>{mission}</AnchorLink> · {where}
                </Text>
              </Stack>
            ) : (
              <Stack gap={4} align="flex-start">
                <Group gap="sm">
                  <Title order={3} ff="monospace">
                    {row.name}
                  </Title>
                  {actions}
                </Group>
                <Text size="sm" c="dimmed">
                  {where}
                </Text>
                {viewConfig}
              </Stack>
            )}
            {data.warnings.map((warning) => (
              <Text key={warning} size="sm" c="yellow">
                {warning}
              </Text>
            ))}
            {row.blocked_by && (
              <Group gap="xs">
                <Text size="sm">Blocked by {stageLabel(row.blocked_by)}</Text>
                <AnchorLink {...launchPage(mission)} search={{ setup: row.blocked_by }} size="sm">
                  View setup log
                </AnchorLink>
              </Group>
            )}
            {data.steps.some(({ step }) => step.name !== row.blocked_by) && (
              <Group gap="xs" role="group" aria-label="Setup prerequisites">
                <Text size="sm" c="dimmed">Setup prerequisites</Text>
                {data.steps.filter(({ step }) => step.name !== row.blocked_by).map(({ step }) => (
                  <AnchorLink key={step.name} {...launchPage(mission)} search={{ setup: step.name }} size="sm">
                    {stageLabel(step.name)} · {stateLabel(step.state)}
                  </AnchorLink>
                ))}
              </Group>
            )}
            {analysis ? (
              <>
                <LiveStanding {...session} />
                {/* Where it stands among its stages: in sight while it runs, with its run's details once it ended. */}
                {active && <LiveStages {...session} />}
                <TitledSection title="Recorded">
                  <RecordedPanel mission={mission} experiment={experiment} name={analysed ? analysed.experiment : row.name} saved={saved} active={active}
                    total={batches} now={active ? at : null}
                    status={`${stateLabel(row.state)}${active && at !== null ? ` · batch ${at}${batches !== null ? ` of ${batches}` : ""}` : ""}`} />
                </TitledSection>
                <Fold title="Log" keptBy="analysisExperiment:log" openFor={hasExperimentError(row) ? "it failed" : null} holds={["its run's output"]}>
                  {log}
                </Fold>
                <Fold title="Run details" keptBy="analysisExperiment:runDetails" openFor={attention}
                  holds={["the stages it went through", "checkpoints and attempts", "files", "record", "config"]}>
                  {!active && <LiveStages {...session} />}
                  <TitledSection title="Checkpoints and attempts">{attempts}</TitledSection>
                  <TitledSection title="Files"><FilesTab mission={mission} experiment={experiment} /></TitledSection>
                  <TitledSection title="Record">{record}</TitledSection>
                  <Group>{viewConfig}</Group>
                </Fold>
              </>
            ) : (
              <>
                <LivePanel {...session} />
                <Tabs value={tab ?? (endedUnstarted || row.blocked_by ? "logs" : "metrics")} onChange={setTab} keepMounted={false}>
                  <Tabs.List>
                    <Tabs.Tab value="metrics">Metrics ({metricRows.length})</Tabs.Tab>
                    <Tabs.Tab value="data">Data ({recordedNames(saved).length})</Tabs.Tab>
                    <Tabs.Tab value="files">Files</Tabs.Tab>
                    <Tabs.Tab value="logs">Logs</Tabs.Tab>
                    <Tabs.Tab value="attempts">
                      Checkpoints and attempts ({data.checkpoints.length}, {data.attempts.length})
                    </Tabs.Tab>
                    <Tabs.Tab value="record">Record</Tabs.Tab>
                  </Tabs.List>
                  <Tabs.Panel value="metrics" pt="sm">{metrics}</Tabs.Panel>
                  <Tabs.Panel value="data" pt="sm">{recordedData}</Tabs.Panel>
                  <Tabs.Panel value="files" pt="sm">
                    {/* Listed on its host while this tab shows. */}
                    <FilesTab mission={mission} experiment={experiment} />
                  </Tabs.Panel>
                  {/* Read only while this tab shows. */}
                  <Tabs.Panel value="logs" pt="sm">{log}</Tabs.Panel>
                  <Tabs.Panel value="attempts" pt="sm">{attempts}</Tabs.Panel>
                  <Tabs.Panel value="record" pt="sm">{record}</Tabs.Panel>
                </Tabs>
              </>
            )}
            <Drawer opened={configShown} onClose={() => setConfigShown(false)} position="right" size="lg" title="Config, fixed at launch">
              <Stack gap="xs">
                <Text size="xs" c="dimmed">
                  <Text span ff="monospace" inherit>
                    tasks/{row.name}/config.yaml
                  </Text>{" "}
                  on {data.host.name}, as the launcher compiled it for this experiment
                </Text>
                <TextBlock value={data.config_text ?? data.config} empty="Session config not on the host yet" maxHeight={900} />
              </Stack>
            </Drawer>
          </Stack>
        );
      }}
    </Loading>
  );
}
