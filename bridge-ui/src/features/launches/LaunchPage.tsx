/** One launch: where it went and how it stands, its experiments and setup
 * steps (refreshed while any is queued or running), and its own events. An analysis launch (the core's `kind`)
 * leads with what it analysed and what it recorded (`AnalysisLaunch`), the rest folded under "Run details". */

import { Accordion, Alert, Anchor, Box, Button, Code, Group, Loader, Modal, Paper, Stack, Text, Title } from "@mantine/core";
import { IconCheck, IconCircle, IconClock, IconMinus, IconX } from "@tabler/icons-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";

import { ActionGlyph, actionIcons } from "../../ui/actionIcons";
import type { Tone } from "../../ui/theme";
import { GeneratedBadge } from "../missions/launchedFiles";
import { AnalysedFrom } from "../comparisons/overview/InMission";
import { overviewLink } from "../comparisons/overview/overviewAddress";
import { useMissionName } from "../missions/missionName";
import { DeleteButton } from "../deletions/DeleteButton";
import { GoneFile } from "../deletions/GoneFile";
import { LocalGraphButton } from "../home/LocalGraph";
import { launchNodeId } from "../home/pages";
import type { ApiError } from "../../api/client";
import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { Loading } from "../../ui/Loading";
import { ago } from "../../ui/format";
import { Fold } from "../../ui/Fold";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { comparisonSearch } from "../comparisons/search";
import { AnnotationBar } from "../annotations/Annotations";
import { AnalysedLine, ResultsLinks, WhatItAnalysed, WhatItRecorded } from "./AnalysisLaunch";
import { LaunchChain } from "./Chain";
import { missionNameOf } from "./launchIds";
import { ExtendForm } from "./Extend";
import { Output } from "../experiments/stages";
import { LaunchProgress } from "./Launch";
import { LaunchRunHistory, RUN_HISTORY } from "./RunEvents";
import { attemptCount } from "./attempts";
import { LaunchRunTree } from "./LaunchRunTree";
import { LaunchTimeline } from "./LaunchTimeline";
import { SetupPipeline } from "./SetupPipeline";
import { NotifyToggle } from "./notifications";
import { LaunchUsage } from "./Usage";
import { OperationAction } from "../operations/OperationAction";
import { CancelSome } from "./CancelSome";
import { OperationsTable } from "../operations/OperationsPage";
import { StateBadge } from "../../ui/StateBadge";
import { hasExperimentError, launchPhases, phaseTitles, type Phase, type PhaseStatus } from "./phases";
import { isActive, launching, RESUMABLE_STATES, useMissionStatus } from "./status";

type Experiment = Model<"ExperimentState">;

/** The mission a launch is of: its mission file, linked; a session file launched by itself, or a file no
 * longer in the repository, named only. */
/** The mission file a launch was made from, as the repository has it now: whether it is still a
 * mission file (or a session file launched by itself: `generated`) or is gone. */
function useLaunchedFile(file: string | null) {
  const missionFiles = useDomain("/api/v1/mission-files", {}, { enabled: file !== null });
  const generated = file !== null && (missionFiles.data?.generated_mission_files.includes(file) ?? false);
  const there = file !== null && (generated || (missionFiles.data?.items.includes(file) ?? false));
  return { there, generated };
}

/** The file a launch was made from: where it is now (`now`, followed through renames and moves; null: gone),
 * saying the name it had then when it has been renamed or moved since; given its `launch`, a file gone says how
 * it went and what can be done about it (`GoneFile`). */
export function LaunchedFrom({ file, now = file, version, launch }: {
  file: string | null; now?: string | null; version: string | null; launch?: string;
}) {
  const shown = now ?? file;
  const { there, generated } = useLaunchedFile(shown);
  if (file === null || shown === null) return null;
  // The version of the file it ran: the ID Git gives its content, shortened as Git shortens it.
  const ran = version && <Text span size="sm" c="dimmed"> · mission file version <Code fz="sm" title={version}>{version.slice(0, 7)}</Code></Text>;
  const renamed = now !== null && now !== file
    && <Text span size="sm" c="dimmed"> · renamed since: launched as <Code fz="sm">{file}</Code></Text>;
  if (there) {
    return (
      <Group gap={6}>
        <Text size="sm">
          of mission <AnchorLink {...overviewLink(shown, launch ? { launch } : {})} ff="monospace" size="sm">{shown}</AnchorLink>{renamed}{ran}
        </Text>
        {generated && <GeneratedBadge />}
      </Group>
    );
  }
  // Gone (no file where it is now) is said, and what can be done about it, on its launch's page.
  if (launch !== undefined && now === null) return <GoneFile file={file} launch={launch} suffix={ran} />;
  return <Text size="sm" c="dimmed">launched from <Code fz="sm">{file}</Code>{ran}</Text>;
}

/** Back to the mission file a launch was made from (called by its mission's name, `missionName`; `recorded`: the
 * name the launch recorded), or (none recorded, or gone) to every launch. */
function LaunchBack({ file, recorded, launch }: { file: string | null; recorded: string; launch?: string }) {
  const { there } = useLaunchedFile(file);
  const name = useMissionName(file, recorded);
  // To its mission's overview, this launch lit.
  return file && there
    ? <BackLink {...overviewLink(file, launch ? { launch } : {})} parentNamed>Back to mission {name}</BackLink>
    : <BackLink to="/launches" parentNamed>Back to launches</BackLink>;
}

function MissionSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Accordion.Item value={title} data-mission-section={title}>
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

/** The setup steps, each with its output (live while it runs). */
function Steps({ mission, steps, stages, releases, openSetup }: {
  mission: string; steps: Experiment[]; stages: Model<"MissionStatus">["setup_stages"];
  releases: Model<"MissionStatus">["setup_releases"]; openSetup?: string;
}) {
  const [shown, setShown] = useState<string | null>(openSetup ?? null);
  useEffect(() => {
    if (openSetup) setShown(openSetup);
  }, [openSetup]);
  return (
    <Stack component="ul" role="list" aria-label="Setup steps" gap="md" m={0} p={0} style={{ listStyle: "none" }}>
      {steps.map((step) => {
        const { name, location, log, waiting_for } = step;
        const showing = shown === name;
        const where = location === "login" ? "Login node" : location === "job" ? "Scheduled job" : location;
        const reason = waiting_for && setupWait.get(waiting_for);
        const detail = step.detail || step.waiting;
        return (
          <Stack key={name} component="li" gap={4}>
            <Group gap="xs">
              <Text component="h5" size="sm" fw={600}>{name === "setup" ? "Environment setup" : name}</Text>
              <StateBadge state={step.state} />
              {where && <Text size="xs" c="dimmed">{where}</Text>}
              {log && (
                <Button variant="subtle" size="compact-xs" aria-expanded={showing}
                  aria-label={`${showing ? "Hide" : "Show"} log for ${name}`} onClick={() => setShown(showing ? null : name)}>
                  {showing ? "Hide log" : "Show log"}
                </Button>
              )}
            </Group>
            {reason && <Text size="xs" c="dimmed">{reason}</Text>}
            {detail && <Text size="sm" c="dimmed" style={{ overflowWrap: "anywhere" }}>{detail}</Text>}
            <SetupPipeline step={name} stages={stages?.[name]} release={releases?.[name]} />
            {showing && (
              <Stack gap="xs" mt="xs">
                <Title order={5}>Setup log · {name}</Title>
                {log
                  ? <Output mission={mission} name={name} attempts={[]} kind="setup" />
                  : <Text size="sm" c="dimmed">No log recorded for this step.</Text>}
              </Stack>
            )}
          </Stack>
        );
      })}
    </Stack>
  );
}

/** States whose experiments resume may run again (see `resumable`). */

const statusStyles = {
  done: [IconCheck, "green"],
  failed: [IconX, "red"],
  stopped: [actionIcons.cancel, "orange"],
  pending: [IconClock, "gray"],
  running: [IconCircle, "yellow"],
  neutral: [IconMinus, "gray"],
} as const;

function MissionPhase({ phase, status, children }: { phase: Phase; status: PhaseStatus; children: ReactNode }) {
  const heading = useId();
  const [Icon, color] = statusStyles[status.tone];
  return (
    <Paper component="section" withBorder p="md" radius="md" data-tone={color satisfies Tone}
      data-mission-phase={phase} aria-labelledby={heading} tabIndex={-1}>
      <Stack gap="xs">
        <Group gap="sm">
          <Title id={heading} order={4} data-toned>{phaseTitles[phase]}</Title>
          <Group gap={4} style={{ color: `var(--mantine-color-${color}-text)` }}>
            <Icon size={16} aria-hidden className={status.tone === "running" ? "mission-phase-pulse" : undefined} />
            <Text size="sm" fw={600}>{status.label}</Text>
          </Group>
        </Group>
        {children}
      </Stack>
    </Paper>
  );
}

/** What in an analysis launch's run details needs attention (they open for it by themselves): a setup step asked
 * for by the page's address, the launch itself in trouble, a setup step failed or blocked; null: nothing. */
function detailsAttention(data: Model<"MissionStatus">, openSetup?: string): string | null {
  if (openSetup) return `showing the setup step ${openSetup}`;
  if (data.problem ?? data.mission.error) return "its launch reports a problem";
  if (data.mission.launch_notice) return "its launch may have been interrupted";
  if (data.steps.some(hasExperimentError)) return "a setup step failed";
  if (data.steps.some((step) => step.blocked_by || step.state === "not started")) return "a setup step is blocked";
  return null;
}

function MissionDetail({ mission, data, openSetup, analyseExperiment }: {
  mission: string; data: Model<"MissionStatus">; openSetup?: string;
  /** An experiment whose newest checkpoint is selected on the run tree, opened at the run phase. */
  analyseExperiment?: string;
}) {
  const content = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [annotations, setAnnotations] = useState(false);
  const [sections, setSections] = useState<string[]>([]);
  const phases = launchPhases(data);
  // Every experiment of it analyses a checkpoint: its page leads with that, the launch's own steps folded.
  const analysis = data.kind === "analysis";
  const active = launching(data.mission) || [...data.steps, ...data.experiments].some(isActive);
  const goTo = (phase: Phase) => {
    const section = content.current?.querySelector<HTMLElement>(`[data-mission-phase="${phase}"]`);
    section?.focus({ preventScroll: true });
    section?.scrollIntoView?.({ block: "start" });
  };
  useEffect(() => {
    if (openSetup) goTo("setup");
    else if (analyseExperiment) goTo("run");
  }, [openSetup, analyseExperiment]);
  // Resume's own choice (interrupted, ended without a record), and cancelled: its job may still be
  // ending, after which resume reads it as interrupted. This page stops refreshing once nothing is
  // queued, so it may never see that; the preparation ("What it would do") reads the status again.
  const resumable = data.experiments.some((row) => RESUMABLE_STATES.has(row.state));
  // An empty status response has not established that there is nothing to resume.
  const canResume = !active && (data.experiments.length === 0 || resumable);
  const canCancel = active || (data.experiments.length === 0 && data.steps.length === 0);
  const failures = data.experiments.filter(hasExperimentError);
  // Named, they need only their own jobs to have ended: one whose job is still ending is left for later.
  const failed = failures.filter((row) => !row.in_queue).map((row) => row.name);
  const showHistory = () => {
    const section = content.current?.querySelector<HTMLElement>(`[data-section="${RUN_HISTORY}"]`);
    section?.focus({ preventScroll: true });
    section?.scrollIntoView?.({ block: "start" });
  };
  // Those the page shows stopped, named: resume's own choice leaves out an experiment cancelled by itself (it was
  // meant to stop), which here is asked for as any other that stopped; what it would do lists each before it is done.
  const stopped = data.experiments.filter((row) => RESUMABLE_STATES.has(row.state) && !row.in_queue).map((row) => row.name);
  const stoppedOnes = stopped.length ? { experiments: stopped } : {};
  const resumeReason = active ? "Waits until no job of this launch is active. One experiment that stopped can be resumed now, from its own page"
    : `No interrupted or cancelled experiments to resume${failed.length ? "; Retry failed runs the failed ones again" : ""}`;
  // The launch's actions, each once: where they are depends on the page's shape.
  const resume = (
    <OperationAction kind="resume" request={{ mission, ...stoppedOnes }} label="Resume" size="xs" variant="filled"
      disabled={!canResume} disabledReason={resumeReason} />
  );
  const retry = failures.length > 0 && (
    // Each from its latest checkpoint, or from its config when it has none (`resume --restart`).
    <OperationAction kind="resume" request={{ mission, experiments: failed, restart: true }}
      label={`Retry failed (${failed.length || failures.length})`} size="xs" color="orange"
      disabled={failed.length === 0} disabledReason="The failed experiments' jobs are still ending" />
  );
  const fetch = <OperationAction kind="fetch" request={{ mission }} label="Fetch" size="xs" variant={active ? "filled" : "light"} />;
  const notify = <NotifyToggle mission={mission} />;
  const remove = (
    <DeleteButton targets={{ launches: [mission] }} label={`launch ${mission}`} withText
      disabled={active ? "It is still running: cancel it first" : null}
      onDeleted={() => void navigate({ to: "/launches" })} />
  );
  const restart = (
    <OperationAction kind="resume" request={{ mission, ...stoppedOnes, restart: true }} label="Resume or restart" size="xs"
      disabled={!canResume} disabledReason={resumeReason} />
  );
  // A training launch's: an analysis runs one pass, so a finished one has nothing left to run on.
  const extend = <ExtendForm mission={mission} experiments={data.experiments} />;
  const compare = (
    <ButtonLink to="/comparisons" search={comparisonSearch({ mission })} variant="light" size="xs" leftSection={<ActionGlyph action="compare" />}>
      Compare sessions
    </ButtonLink>
  );
  const cancelAll = (
    <OperationAction kind="cancel" request={{ mission }} label="Cancel all" color="red" size="xs"
      disabled={!canCancel} disabledReason="No active jobs to cancel" />
  );
  const cancelSome = <CancelSome mission={mission} experiments={data.experiments} />;
  const annotate = <Button variant="light" size="xs" onClick={() => setAnnotations(true)}>Edit launch annotations</Button>;
  // How the launch went, step by step: the whole page of a training launch, an analysis launch's run details.
  const details = (
    <>
      <LaunchTimeline phases={phases} goTo={goTo} />
      <MissionPhase phase="launch" status={phases.launch}>
        {data.mission.launch_notice && (
          <Alert color="orange"
            title={data.mission.state === "submit_interrupted" ? "Its launch was interrupted" : "Its launch may have been interrupted"}>
            <Text size="sm" style={{ whiteSpace: "pre-line" }}>{data.mission.launch_notice}</Text>
          </Alert>
        )}
        {(data.problem ?? data.mission.error) && (
          <Alert color="red" title="The launch says">
            {data.problem ?? data.mission.error}
          </Alert>
        )}
        {data.warnings.map((warning) => (
          <Text key={warning} size="sm" c="yellow">
            {warning}
          </Text>
        ))}
        <LaunchProgress mission={mission} launching={launching(data.mission)} />
      </MissionPhase>
      <MissionPhase phase="setup" status={phases.setup}>
        {data.steps.length > 0
          ? <Steps key={openSetup} mission={mission} steps={data.steps} stages={data.setup_stages}
              releases={data.setup_releases} openSetup={openSetup} />
          : <Text size="sm" c="dimmed">No setup steps reported</Text>}
      </MissionPhase>
      <MissionPhase phase="run" status={phases.run}>
        <LaunchRunHistory launch={data.mission} failed={failed.length > 0} />
        <LaunchRunTree data={data} experiment={analyseExperiment} runsOnly={analysis} />
      </MissionPhase>
      <Accordion multiple variant="separated" transitionDuration={0} value={sections} onChange={setSections}>
        <MissionSection title="Usage"><LaunchUsage mission={mission} /></MissionSection>
        <MissionSection title="Action history"><OperationsTable mission={mission} /></MissionSection>
        <LaunchChain mission={mission} />
      </Accordion>
    </>
  );
  return (
    <Stack ref={content}>
      <Stack gap="xs">
        <LaunchBack file={data.mission.file_now ?? data.mission.launched_file ?? null} recorded={missionNameOf(data.mission.mission)}
          launch={data.mission.mission} />
        <Group gap="sm" align="baseline">
          <Title order={3} ff="monospace" style={{ overflowWrap: "anywhere" }}>{analysis ? "Analysis launch" : "Launch"}: {data.mission.mission}</Title>
          <StateBadge state={data.mission.state ?? data.mission.status} />
          <LocalGraphButton around={launchNodeId(data.mission.mission)} name={data.mission.mission} />
        </Group>
        <LaunchedFrom file={data.mission.launched_file ?? null} now={data.mission.file_now ?? null}
          version={data.mission.mission_file_version ?? null} launch={data.mission.mission} />
        {analysis ? (
          <>
            <AnalysedLine data={data} />
            {/* What matters to an analysis; the rest of the launch's actions are in its run details. */}
            <Group gap="xs">
              <ResultsLinks launch={data.mission} />
              {cancelAll}
              {fetch}
              {canResume && resume}
              {retry}
              {notify}
              {annotate}
              {remove}
            </Group>
          </>
        ) : (
          <>
            <AnalysedFrom launch={data.mission} />
            <Text size="sm" c="dimmed">
              on <b>{data.host.name}</b> ({data.host.transport}) · launched {ago(data.mission.created)} ·{" "}
              {data.mission.attempts.length > 0
                ? <Anchor component="button" type="button" size="sm" onClick={showHistory}>{attemptCount(data.mission)} attempts</Anchor>
                : "1 attempt"}
              {data.mission.description ? ` · ${data.mission.description}` : ""}
            </Text>
            <Group gap="xs">
              {resume}
              {retry}
              {fetch}
              {notify}
              {remove}
            </Group>
            <Box component="details" w="fit-content">
              <Box component="summary" style={{ cursor: "pointer" }}>More actions</Box>
              <Group gap="xs" py="xs">
                {restart}
                {extend}
                {compare}
                {cancelAll}
                {cancelSome}
                {annotate}
              </Group>
            </Box>
          </>
        )}
      </Stack>
      {analysis ? (
        <>
          <WhatItAnalysed data={data} />
          <WhatItRecorded launch={data.mission} />
          <Fold title="Run details" keptBy="analysisLaunch:runDetails" openFor={detailsAttention(data, openSetup)}
            holds={["launch and setup steps", "runs", "usage", "action history", "chain", "resume and other actions"]}>
            <Group gap="xs" role="group" aria-label="More actions">
              {!canResume && resume}
              {restart}
              {compare}
              {cancelSome}
            </Group>
            {details}
          </Fold>
        </>
      ) : details}
      <Modal opened={annotations} onClose={() => setAnnotations(false)} title="Launch annotations"
        closeButtonProps={{ "aria-label": "Close launch annotations" }}>
        <AnnotationBar target={{ mission }} />
      </Modal>
    </Stack>
  );
}

/** The launch phase's status while the host has not said how the launch is. */
const READING_THE_HOST: PhaseStatus = { tone: "neutral", label: "Reading its status on the host" };

/** How long the host may take before the page shows what this machine knows. */
export const HOST_SLOW_MS = 1500;

/** Whether `pending` has gone on for `ms`. */
function useSlow(pending: boolean, ms: number): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(timer);
  }, [pending, ms]);
  return slow;
}

/** A launch this machine has no record of: deleted here (a link to where it is restored), else the bridge's error. */
function NoLaunch({ mission, error }: { mission: string; error: ApiError }) {
  const deleted = useDomain("/api/v1/deletions", { params: { query: { launch: mission } } });
  const deletion = deleted.data?.find((item) => item.launches.some((removed) => removed.launch === mission && !removed.back));
  if (deleted.isLoading) return <Loading query={deleted}>{() => null}</Loading>;
  if (!deletion) return <ErrorPanel error={error} />;
  return (
    <Stack>
      <BackLink to="/launches" parentNamed>Back to launches</BackLink>
      <Title order={3} ff="monospace" style={{ overflowWrap: "anywhere" }}>Launch: {mission}</Title>
      <Text size="sm">
        This launch was deleted:{" "}
        <AnchorLink to="/deleted" search={{ deletion: deletion.id }} size="sm">restore it from Deleted</AnchorLink>.
      </Text>
    </Stack>
  );
}

/** A mission's page. When its host is slow to answer (a transfer keeps it
 * busy) or cannot, its launch shows as this machine knows it. */
export function LaunchPage({ mission, openSetup, analyseExperiment }: { mission: string; openSetup?: string; analyseExperiment?: string }) {
  const status = useMissionStatus(mission, true);
  const slow = useSlow(status.data === undefined && !status.error, HOST_SLOW_MS);
  if (status.data !== undefined) {
    return <MissionDetail mission={mission} data={status.data} openSetup={openSetup} analyseExperiment={analyseExperiment} />;
  }
  if (status.error?.code === "not_found") return <NoLaunch mission={mission} error={status.error} />;
  if (!status.error && !slow) return <Loading query={status}>{() => null}</Loading>;
  return (
    <Stack>
      <LaunchBack file={null} recorded="" />
      <Title order={3} ff="monospace" style={{ overflowWrap: "anywhere" }}>Launch: {mission}</Title>
      {status.error
        ? <ErrorPanel error={status.error} title="Could not read status from the host" />
        : (
          <Group gap="xs">
            <Loader size="xs" />
            <Text size="sm" c="dimmed">Loading status…</Text>
          </Group>
        )}
      <MissionPhase phase="launch" status={READING_THE_HOST}>
        <LaunchProgress mission={mission} launching={false} />
      </MissionPhase>
    </Stack>
  );
}
