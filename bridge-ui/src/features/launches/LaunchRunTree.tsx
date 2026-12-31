/** A launch's runs as they train (the launch page's run phase): the tree of its runs, each run's progress drawn
 * on its row as it comes (`runProgress`, read from the launch's progress stream), its checkpoints as rings to
 * select (each saying what analysed it), the analyses run on it (a card each, newest first: `AnalysesRun`), and
 * a new analysis of the selected checkpoints: an analysis session file selected, how much of the selection it
 * analysed already, whether an analysis of them with it would launch (its recipes previewed as a mission
 * file's are), and the ways to start one (`AnalyseLinks`: a launch of the session file's own mission). */

import { Badge, Button, Group, List, Paper, Select, Stack, Text, Title } from "@mantine/core";
import { type ReactNode, useMemo, useState } from "react";

import { useDomain, useDomainPost, useStream } from "../../api/hooks";
import { streamUrl } from "../../api/stream";
import { useDebounced } from "../../ui/debounce";
import { useKept } from "../../ui/kept";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ButtonLink } from "../../ui/links";
import { campaignOf, newAnalysisMissionPath } from "../campaigns/campaigns";
import { NotFetched } from "../comparisons/FetchMetrics";
import { missionsToFetch } from "../comparisons/search";
import { plural } from "../missions/describe";
import { type CheckpointRule, launchOnly, launchSetting, type Picks } from "../missions/draft";
import { AnalyseLinks, pickedCount, type RuleMatching } from "./AnalyseCheckpoints";
import { AnalysesRun } from "./AnalysesRun";
import { type AnalysisCard, analysesAt, analysisCards, coveredOf, groupedProblems, ranAnalyses } from "./analysisCards";
import { type AnalysedReading, useLaunchAnalyses } from "./launchAnalyses";
import { CheckpointsRead } from "./Checkpoints";
import { RunsTree } from "./RunsTree";
import { levelNames, nodeName, runsOfListing, type TreeNode } from "./experimentTree";
import { checkpointKey, latestOf, latestOfEach, type Listed, picksOf } from "./checkpointSelection";
import { RUN_LINKS_WIDTH, RunLinks } from "./RunLinks";
import { SelectByRule, useRuleMatches } from "./SelectByRule";
import { foldProgress, type RunProgress, unlistedSaved, withProgress, withStages } from "./runProgress";
import { isActive, type useMissionStatus } from "./status";

/** How long selecting settles before the opened analysis is checked again (ms). */
/** The most problems a card lists. */
const PROBLEMS_LISTED = 5;
const CHECK_AFTER_MS = 600;

type Status = NonNullable<ReturnType<typeof useMissionStatus>["data"]>;

/** Whether an analysis of the selected checkpoints (or, none selected, of
 * those `matching` chooses) with `file` would launch: its draft, previewed
 * on `host` as the mission builder previews it. */
function AnalysisCheck({ mission, file, picks, matching, host }: {
  mission: string; file: string; picks: Picks; matching?: RuleMatching; host: string | null;
}) {
  const byPicks = pickedCount(picks) > 0 ? { session_file: file, mission, picks } : null;
  const byRule = byPicks === null && matching && matching.count > 0
    ? { session_file: file, mission, rule: { ...matching.rule }, experiments: matching.experiments } : null;
  const settledPicks = useDebounced(byPicks, CHECK_AFTER_MS);
  const settledRule = useDebounced(byRule, CHECK_AFTER_MS);
  const pickedDraft = useDomainPost("/api/v1/mission-draft/analysis", settledPicks);
  const ruleDraft = useDomainPost("/api/v1/mission-draft/analysis-by-rule", settledRule);
  const draft = byPicks ? pickedDraft : ruleDraft;
  const campaigns = useDomain("/api/v1/campaigns", {}, { refetchOnWindowFocus: false });
  const hosts = useDomain("/api/v1/hosts", {});
  const listed = host !== null && (hosts.data?.items ?? []).some((item) => item.name === host);
  // When the card opened: the time its file would be named by (one, so the preview is asked once).
  const [openedAt] = useState(() => new Date());
  const asked = byPicks !== null || byRule !== null;
  const body = asked && draft.data && campaigns.data && !hosts.isPending
    ? {
      path: newAnalysisMissionPath(campaigns.data, file, String(draft.data.name ?? "analysis"), mission, openedAt),
      mission: draft.data, host: listed ? host : null, code_from: "working_tree" as const,
    }
    : null;
  const preview = useDomainPost("/api/v1/mission-files/preview", body);
  if (!asked) {
    return <Text size="xs" c="dimmed">Select checkpoints (or select by rule) to check what an analysis with it would launch.</Text>;
  }
  if (draft.error) return <ErrorPanel error={draft.error} title="Could not make its draft" />;
  if (preview.error) return <ErrorPanel error={preview.error} title="Could not check it" />;
  if (!preview.data || preview.isPlaceholderData || draft.isPlaceholderData) {
    return <Text size="xs" c="dimmed">Checking…</Text>;
  }
  // Only what this page decides: how it is launched (its resources, its code) is its launch box's.
  const problems = preview.data.problems.filter((problem) => !launchOnly(problem) && !launchSetting(problem));
  const grouped = groupedProblems(problems.map((problem) => problem.message));
  const where = listed ? `on ${host}` : "on the default host";
  return (
    <Stack gap={2} aria-label={`Check of ${file}`}>
      {problems.length === 0
        ? <Text size="xs" c="green">Would launch {plural(preview.data.experiments.length, "experiment")} {where}.</Text>
        : (
          <>
            <Text size="xs" c="red">Would not launch {where}: {plural(grouped.length, "problem")}.</Text>
            <List size="xs" spacing={2}>
              {grouped.slice(0, PROBLEMS_LISTED).map((problem, index) => (
                <List.Item key={index}>
                  {problem.experiments > 1 ? `${plural(problem.experiments, "experiment")}: ` : ""}{problem.message}
                </List.Item>
              ))}
            </List>
            {grouped.length > PROBLEMS_LISTED && (
              <Text size="xs" c="dimmed">and {grouped.length - PROBLEMS_LISTED} more: previewing the analysis lists each.</Text>
            )}
          </>
        )}
    </Stack>
  );
}

/** What is said of an analysis session file no analysis read names, by what is known of them. */
const NOT_ANALYSED_WITH: Record<AnalysedReading, string> = {
  read: "Not analysed with yet.",
  reading: "Reading what was analysed with it before…",
  unreadable: "What was analysed with it before could not be read.",
};

/** A new analysis: its session file selected from the repository's (`cards`, in order), how much of the
 * selection it analysed already, whether an analysis of them with it would launch, and the ways to start one. */
function NewAnalysis({ cards, card, reading, onCard, selected, campaigns, training, ...analyse }: {
  cards: AnalysisCard[];
  card: AnalysisCard | null;
  reading: AnalysedReading;
  onCard: (file: string) => void;
  selected: Set<string>;
  campaigns: Map<string, string | null>;
  training: string;
  mission: string;
  picks: Picks;
  matching?: RuleMatching;
  host: string | null;
  offerWhenItEnds: boolean;
}) {
  if (card === null) {
    return <Text size="sm" c="dimmed">No analysis session file in the repository yet: make one under a campaign's sessions.</Text>;
  }
  const campaign = campaigns.get(card.file) ?? null;
  const covered = coveredOf(card, selected);
  return (
    <Paper component="section" withBorder p="xs" aria-label="New analysis" data-tone="violet">
      <Stack gap={6}>
        <Group gap="xs" align="end">
          <Select size="xs" label="Analysis session file" aria-label="Analysis session file" searchable allowDeselect={false}
            w={{ base: "100%", sm: 460 }} data={cards.map((each) => each.file)} value={card.file}
            onChange={(file) => file !== null && onCard(file)} comboboxProps={{ withinPortal: false }} />
          {campaign && <Badge size="xs" variant="light" tt="none" mb={6}>{campaign}</Badge>}
        </Group>
        <Text size="xs" c="dimmed">
          {card.launches.length === 0
            ? NOT_ANALYSED_WITH[reading]
            : `Analysed ${plural(card.covered.size, "checkpoint")} with it before, in ${plural(card.launches.length, "launch", "launches")}`
              + (selected.size > 0 ? `; ${covered} of the ${selected.size} selected.` : ".")}
        </Text>
        <AnalysisCheck mission={analyse.mission} file={card.file} picks={analyse.picks} matching={analyse.matching} host={analyse.host} />
        <Group gap="xs">
          <AnalyseLinks {...analyse} sessionFile={card.file} />
          {card.launches.length > 1 && (
            <ButtonLink to="/launches/$launch/analysis/results" params={{ launch: training }} search={{ file: card.file }}
              size="xs" variant="subtle">
              {`View the results of its ${card.launches.length} analyses together`}
            </ButtonLink>
          )}
        </Group>
      </Stack>
    </Paper>
  );
}

function Analysing({ listed, file, host, campaign, experiment, active, progress, scheduled, attempts, runActions }: {
  listed: Listed; file: string | null; host: string | null; campaign: string | null; experiment?: string; active: boolean;
  progress: ReadonlyMap<string, RunProgress>; scheduled: ReadonlyMap<string, string>; attempts: ReadonlyMap<string, number>;
  /** What each run's row offers after its name (its links). */
  runActions: { width: number; render: (run: string) => ReactNode };
}) {
  const mission = listed.mission;
  // The page's choices are kept: come back to (from an analysis's results, say), it is as it was left.
  const kept = `analyse:${mission}:${experiment ?? ""}`;
  const [selected, setSelected] = useKept<Set<string>>(`${kept}:picked`, () => (experiment ? latestOf(listed, experiment) : new Set()));
  const [ruleShown, setRuleShown] = useKept(`${kept}:rule-shown`, false);
  const [rule, setRule] = useKept<CheckpointRule>(`${kept}:rule`, {});
  const [ruleExperiments, setRuleExperiments] = useKept<string[]>(`${kept}:rule-runs`, []);
  const [opened, setOpened] = useKept<string | null>(`${kept}:file`, null);
  /** The branch of the tree the selecting buttons act on (none: every run). */
  const [branch, setBranch] = useKept<TreeNode | null>(`${kept}:branch`, null);
  const onBranch = (node: TreeNode | null) => {
    setBranch(node);
    setRuleExperiments(node && node.depth > 0 ? node.runs : []);
  };
  const scope = branch && branch.depth > 0 ? branch : null;
  const names = useMemo(() => levelNames(listed), [listed]);
  const treeRuns = useMemo(() => withProgress(runsOfListing(listed), progress, scheduled, attempts),
    [listed, progress, scheduled, attempts]);
  // A ring the stream drew before the listing has it is selected once listed.
  const listedKeys = useMemo(() => (unlistedSaved(treeRuns) === 0 ? undefined
    : new Set(listed.experiments.flatMap((item) => item.checkpoints.map((checkpoint) => checkpointKey(item.experiment, checkpoint.iteration!))))),
  [treeRuns, listed]);
  const picks = useMemo(() => picksOf(selected), [selected]);
  const matched = useRuleMatches(listed, rule, ruleExperiments);
  const { analyses, newestFirst, pending, running, summary, placed, reading } = useLaunchAnalyses(mission);
  const sessions = useDomain("/api/v1/configs", {});
  const campaigns = useDomain("/api/v1/campaigns", {}, { refetchOnWindowFocus: false });
  const files = useMemo(
    () => (sessions.data ?? []).filter((file) => file.session_type === "analysis").map((file) => file.path),
    [sessions.data],
  );
  const cards = useMemo(() => analysisCards(files, placed?.results ?? [], newestFirst), [files, placed, newestFirst]);
  const at = useMemo(() => analysesAt(cards), [cards]);
  const campaignNames = useMemo(
    () => new Map(cards.map((card) => [card.file, campaignOf(campaigns.data ?? [], card.file)?.name ?? null])),
    [cards, campaigns.data],
  );
  // Those analysed with first (most recently first), then the launch's campaign's.
  const ordered = useMemo(
    () => [...cards].sort((a, b) => Number(!a.launches.length) - Number(!b.launches.length)
      || Number(campaignNames.get(b.file) === campaign) - Number(campaignNames.get(a.file) === campaign)),
    [cards, campaignNames, campaign],
  );
  const runnable = useMemo(() => ordered.filter((card) => card.runnable), [ordered]);
  const open = runnable.find((card) => card.file === opened) ?? runnable[0] ?? null;
  const ran = useMemo(() => {
    const oneSessionFile = new Map((analyses.data?.items ?? []).map((item) => [item.mission, item.one_session_file ?? null]));
    return ranAnalyses(newestFirst, placed?.results ?? [], (each) => oneSessionFile.get(each) ?? null);
  }, [newestFirst, placed, analyses.data]);
  const toFetch = missionsToFetch(summary.error, newestFirst);
  const matching = ruleShown && matched.problem === null
    ? { rule, experiments: ruleExperiments, count: matched.matches.size } : undefined;
  const total = listed.experiments.reduce((count, item) => count + item.checkpoints.length, 0);
  return (
    <Stack gap="lg">
      <Stack gap="xs" aria-label="Select checkpoints">
        <Text size="xs" c="dimmed">
          {plural(total, "checkpoint")}, read {listed.where}. Each run's line grows as it trains; a ring is a checkpoint it saved.
          Hover a ring to see what analysed it; the opened analysis's are lit.
        </Text>
        {experiment && latestOf(listed, experiment).size === 0 && (
          <Text size="xs" c="yellow.8">{experiment} has no complete checkpoint listed here.</Text>
        )}
        <RunsTree comparing scored file={file} runs={treeRuns} selecting={{ selected: selected, onSelected: setSelected, selectable: listedKeys }} lit={open?.covered}
          analysed={at} checkpointsLit runActions={runActions} branch={branch?.id ?? null} onBranch={onBranch} />
        {scope && (
          <Group gap={6} aria-label="Focused branch">
            <Text size="sm" c="dimmed">Selecting the latest of each and by rule in</Text>
            <Text size="sm" fw={600}>{nodeName(scope, names)}</Text>
            <Text size="sm" c="dimmed">({plural(scope.runs.length, "run")})</Text>
            <Button size="compact-xs" variant="subtle" onClick={() => onBranch(null)}>Select in every run</Button>
          </Group>
        )}
        {ruleShown && (
          <SelectByRule listed={listed} rule={rule} experiments={ruleExperiments} matched={matched} onRule={setRule}
            onExperiments={setRuleExperiments} onSelect={setSelected} />
        )}
        <Group>
          <Text size="sm" aria-label="Selected">{plural(selected.size, "checkpoint")} selected</Text>
          <Button size="xs" variant="light" onClick={() => setSelected(latestOfEach(listed, scope?.runs))}>
            {scope ? `Select the latest of each of its ${plural(scope.runs.length, "run")}` : "Select the latest of each"}
          </Button>
          <Button size="xs" variant="light" aria-expanded={ruleShown} onClick={() => setRuleShown((shown) => !shown)}>Select by rule</Button>
          <Button size="xs" variant="subtle" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>Clear selection</Button>
        </Group>
      </Stack>
      <Stack gap="xs" aria-label="New analysis of the selected checkpoints">
        <Title order={4}>New analysis</Title>
        <Text size="xs" c="dimmed">
          An analysis session file of the repository, checked against the selected checkpoints (or the rule's) as a launch
          would be; its buttons open the mission builder on a new analysis mission.
        </Text>
        {sessions.isPending ? <Text size="xs" c="dimmed">Loading…</Text> : (
          <NewAnalysis cards={runnable} card={open} reading={reading} onCard={setOpened} selected={selected} campaigns={campaignNames} training={mission}
            mission={mission} picks={picks} matching={matching} host={host} offerWhenItEnds={active} />
        )}
      </Stack>
      <Stack gap="xs" aria-label="Analyses">
        <Title order={4}>Analyses run</Title>
        <Text size="xs" c="dimmed">Each analysis launched on these checkpoints, newest first.</Text>
        {analyses.error && <Text size="xs" c="red">its analyses could not be listed: {analyses.error.message}</Text>}
        {analyses.data && newestFirst.length === 0 && (
          <Text size="xs" c="dimmed">
            No analysis of these checkpoints found. Analyses launched before receipts named what they analyse are not found
            here; compare them on the Comparisons page.
          </Text>
        )}
        {toFetch.length > 0 && <NotFetched missions={toFetch} />}
        {summary.error && toFetch.length === 0 && (
          <Text size="xs" c="red">what its analyses analysed could not be read: {summary.error.message}</Text>
        )}
        {newestFirst.length > 0 && reading === "reading" && <Text size="xs" c="dimmed">Reading its analyses…</Text>}
        {placed && placed.notes.length > 0 && (
          <Text size="xs" c="dimmed" aria-label="Results not placed">{placed.notes.join("; ")}</Text>
        )}
        {running.error && <Text size="xs" c="dimmed">whether its analyses are still running could not be looked up: {running.error.message}</Text>}
        {newestFirst.length > 0 && (
          <AnalysesRun ran={ran} reading={reading} launches={analyses.data?.items ?? []} pending={pending} training={mission} />
        )}
      </Stack>
    </Stack>
  );
}

/** The streams' place: what the launch's runs said of their progress so far, by run. */
const NO_PROGRESS: ReadonlyMap<string, RunProgress> = new Map();

/** A launch's runs as they train (its page's run phase). `experiment`: that experiment's newest checkpoint
 * selected. Its runs' progress is followed while the launch is active, read once otherwise. `runsOnly`: an analysis
 * launch, whose runs save no checkpoints to select or analyse: its runs as its status has them, alone, each drawn
 * by the stages it goes through (one pass: its iterations are no axis; `withStages`). */
export function LaunchRunTree({ data, experiment, runsOnly = false }: { data: Status; experiment?: string; runsOnly?: boolean }) {
  const mission = data.mission.mission;
  const active = data.mission.active ?? false;
  const file = data.mission.file_now ?? data.mission.launched_file ?? null;
  const live = useStream(
    streamUrl("/api/v1/missions/{mission}/progress/events", { path: { mission }, query: { follow: active } }),
    foldProgress, NO_PROGRESS, null,
  );
  const scheduled = useMemo(() => new Map(data.experiments.map((row) => [row.name, row.state])), [data.experiments]);
  // The attempt each run's state is about (the tree marks a later one's).
  const attempts = useMemo(() => new Map(data.experiments.flatMap((row) => (row.attempt != null ? [[row.name, row.attempt] as const] : []))),
    [data.experiments]);
  const saved = [...live.state.values()].reduce((count, run) => count + run.checkpoints.length, 0);
  // Each run's links after its name, how it stands (as the launch's status has it) said on hover.
  const states = useMemo(() => new Map(data.experiments.map((row) => [row.name, row])), [data.experiments]);
  const runActions = useMemo(() => ({
    width: RUN_LINKS_WIDTH, render: (run: string) => <RunLinks mission={mission} run={run} state={states.get(run)} />,
  }), [mission, states]);
  // Its runs as its status has them, no checkpoints: shown while they are listed, or when they cannot be.
  const statusRuns = useMemo(() => withProgress(runsOfListing({
    warnings: [], mission, where: "", experiments: data.experiments.map((row) => ({ experiment: row.name, variant: row.variant ?? [], settings: row.settings, checkpoints: [] })),
  }), live.state, scheduled, attempts), [mission, data.experiments, live.state, scheduled, attempts]);
  const unlisted = data.experiments.length > 0 ? <RunsTree comparing scored file={file} runs={statusRuns} checkpointsLit runActions={runActions} /> : null;
  const unfollowed = live.error && <Text size="xs" c="dimmed">How far its runs are could not be read: {live.error.message}</Text>;
  const staged = useMemo(() => (runsOnly ? withStages(statusRuns, live.state) : null), [runsOnly, statusRuns, live.state]);
  if (staged) {
    return (
      <Stack gap="xs">
        <Title order={4}>Runs</Title>
        {unfollowed}
        {data.experiments.length > 0
          ? <RunsTree comparing scored file={file} runs={staged.runs} stages={{ strip: staged.strip }} runActions={runActions} />
          : <Text size="sm" c="dimmed">No runs reported yet.</Text>}
      </Stack>
    );
  }
  return (
    <Stack gap="xs">
      <Title order={4}>Runs and checkpoints</Title>
      {unfollowed}
      <CheckpointsRead mission={mission} experiments={data.mission.experiment_count ?? null} host={data.mission.launched_with_host ?? null}
        readAgain={saved} whileListing={unlisted}
        unread={(error) => (
          <Stack gap="xs">
            <Text size="sm" c="red">Its checkpoints could not be listed ({error.message}): its runs are shown without them.</Text>
            {unlisted}
          </Stack>
        )}>
        {(listed) => (
          <Analysing listed={listed} file={file} host={data.mission.launched_with_host ?? null} campaign={data.mission.campaign ?? null}
            experiment={experiment} active={active || data.experiments.some(isActive)} progress={live.state} scheduled={scheduled} attempts={attempts}
            runActions={runActions} />
        )}
      </CheckpointsRead>
    </Stack>
  );
}
