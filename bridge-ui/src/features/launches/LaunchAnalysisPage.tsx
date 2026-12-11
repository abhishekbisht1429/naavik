/** Analysing a training launch (`/launches/$launch/analysis`): the launch in
 * short, its checkpoints as a grid to pick from (each cell saying how many
 * analyses have analysed it), and the analyses: one card per analysis
 * session file of the repository (and per analysis its results name that
 * the repository has not), each saying which checkpoints it analysed and,
 * opened, whether an analysis of the picked checkpoints with it would
 * launch (the draft previewed as the mission builder previews it), with
 * the ways to start one (`AnalyseLinks`). */

import { LONG_LIST_HEIGHT } from "../../ui/DataTable";
import { Badge, Box, Button, Code, Group, List, Paper, Stack, Text, Title } from "@mantine/core";
import { useMemo, useState } from "react";

import { useDomain, useDomainPost } from "../../api/hooks";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago } from "../../ui/format";
import { ActionGlyph } from "../../ui/actionIcons";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { StateBadge } from "../../ui/StateBadge";
import { campaignOf, newAnalysisMissionPath } from "../campaigns/campaigns";
import { NotFetched } from "../comparisons/FetchMetrics";
import { missionsToFetch } from "../comparisons/search";
import { plural } from "../missions/describe";
import { type CheckpointRule, launchOnly, launchSetting, type Picks } from "../missions/draft";
import { AnalyseLinks, pickedCount, type RuleMatching } from "./AnalyseCheckpoints";
import { type AnalysisCard, analysesAt, analysisCards, coveredOf, groupedProblems } from "./analysisCards";
import { useLaunchAnalyses } from "./AnalysisResults";
import { CheckpointsRead } from "./Checkpoints";
import { ExperimentTree } from "./ExperimentTree";
import { levelNames, nodeName, type TreeNode } from "./experimentTree";
import { latestOf, latestOfEach, type Listed, picksOf } from "./checkpointPicks";
import { LaunchedFrom } from "./LaunchPage";
import { PickByRule, useRuleMatches } from "./PickByRule";
import { useMissionStatus } from "./status";

/** The analyses' list's height at most: longer, it scrolls inside. */

/** How long picking settles before the opened analysis is checked again (ms). */
/** The most problems a card lists. */
const PROBLEMS_LISTED = 5;
const CHECK_AFTER_MS = 600;

type Status = NonNullable<ReturnType<typeof useMissionStatus>["data"]>;

/** The launch in short: its state, the file it ran, where and when, and its experiments. */
function LaunchSummary({ data }: { data: Status }) {
  const { mission } = data;
  return (
    <Stack gap={4} aria-label="Launch summary">
      <Group gap="sm">
        <StateBadge state={mission.state ?? mission.status} />
        <Text size="sm">{plural(mission.experiment_count ?? data.experiments.length, "experiment")}</Text>
      </Group>
      <LaunchedFrom file={mission.launched_file ?? null} version={mission.mission_file_version ?? null} />
      <Text size="sm" c="dimmed">
        on <b>{data.host.name}</b> · launched {ago(mission.created)}
        {mission.description ? ` · ${mission.description}` : ""}
      </Text>
    </Stack>
  );
}

/** Whether an analysis of the picked checkpoints (or, none picked, of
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
    return <Text size="xs" c="dimmed">Pick checkpoints (or give a rule) to check what an analysis with it would launch.</Text>;
  }
  if (draft.error) return <ErrorPanel error={draft.error} title="Could not make its draft" />;
  if (preview.error) return <ErrorPanel error={preview.error} title="Could not check it" />;
  if (!preview.data || preview.isPlaceholderData || draft.isPlaceholderData) {
    return <Text size="xs" c="dimmed">Checking…</Text>;
  }
  // Only what this page decides: how it is launched (its job's resources, whether its file is committed)
  // is the builder's.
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
              <Text size="xs" c="dimmed">and {grouped.length - PROBLEMS_LISTED} more: open it in the mission builder to see each.</Text>
            )}
          </>
        )}
    </Stack>
  );
}

function Card({ card, open, onOpen, picked, campaign, ...analyse }: {
  card: AnalysisCard;
  open: boolean;
  onOpen: () => void;
  picked: Set<string>;
  campaign: string | null;
  mission: string;
  picks: Picks;
  matching?: RuleMatching;
  host: string | null;
  offerWhenItEnds: boolean;
}) {
  const covered = coveredOf(card, picked);
  return (
    <Paper component="section" withBorder p="xs" aria-label={`Analysis ${card.file}`} data-tone={open ? "violet" : undefined}>
      <Stack gap={6}>
        <Group gap="xs" justify="space-between" wrap="nowrap">
          <Group gap="xs">
            <Code>{card.file}</Code>
            {campaign && <Badge size="xs" variant="light" tt="none">{campaign}</Badge>}
            {!card.runnable && <Badge size="xs" color="gray" variant="light" tt="none">not an analysis session file here now</Badge>}
          </Group>
          {card.runnable && !open && (
            <Button size="compact-xs" variant="light" aria-expanded={false} onClick={onOpen}
              title="Check whether an analysis of the picked checkpoints with it would launch">
              Check
            </Button>
          )}
        </Group>
        <Text size="xs" c="dimmed">
          {card.launches.length === 0
            ? "Not analysed with yet."
            : `Analysed ${plural(card.covered.size, "checkpoint")} in ${plural(card.launches.length, "launch", "launches")}`
              + (picked.size > 0 ? `; ${covered} of the ${picked.size} picked.` : ".")}
        </Text>
        {open && card.runnable && <AnalysisCheck mission={analyse.mission} file={card.file} picks={analyse.picks} matching={analyse.matching} host={analyse.host} />}
        <Group gap="xs">
          {card.runnable && <AnalyseLinks {...analyse} sessionFile={card.file} />}
          {card.launches.length > 0 && (
            <ButtonLink to="/launches/$launch/analysis/results" params={{ launch: analyse.mission }} search={{ file: card.file }}
              size="xs" variant="outline" leftSection={<ActionGlyph action="analyse" />}>
              View results
            </ButtonLink>
          )}
        </Group>
      </Stack>
    </Paper>
  );
}

function Analysing({ listed, host, campaign, experiment, active }: {
  listed: Listed; host: string | null; campaign: string | null; experiment?: string; active: boolean;
}) {
  const mission = listed.mission;
  const [picked, setPicked] = useState<Set<string>>(() => (experiment ? latestOf(listed, experiment) : new Set()));
  const [ruleShown, setRuleShown] = useState(false);
  const [rule, setRule] = useState<CheckpointRule>({});
  const [ruleExperiments, setRuleExperiments] = useState<string[]>([]);
  const [opened, setOpened] = useState<string | null>(null);
  /** The branch of the tree the picking buttons act on (none: every run). */
  const [branch, setBranch] = useState<TreeNode | null>(null);
  const onBranch = (node: TreeNode | null) => {
    setBranch(node);
    setRuleExperiments(node && node.depth > 0 ? node.experiments : []);
  };
  const scope = branch && branch.depth > 0 ? branch : null;
  const names = useMemo(() => levelNames(listed), [listed]);
  const picks = useMemo(() => picksOf(picked), [picked]);
  const matched = useRuleMatches(listed, rule, ruleExperiments);
  const { analyses, newestFirst, pending, running, summary, placed } = useLaunchAnalyses(mission);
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
  const open = ordered.find((card) => card.file === opened && card.runnable) ?? ordered.find((card) => card.runnable) ?? null;
  const toFetch = missionsToFetch(summary.error, newestFirst);
  const matching = ruleShown && matched.problem === null
    ? { rule, experiments: ruleExperiments, count: matched.matches.size } : undefined;
  const total = listed.experiments.reduce((count, item) => count + item.checkpoints.length, 0);
  return (
    <Stack gap="lg">
      <Stack gap="xs" aria-label="Pick checkpoints">
        <Title order={4}>Checkpoints</Title>
        <Text size="xs" c="dimmed">
          {plural(total, "checkpoint")}, read {listed.where}. Analysed checkpoints are grey (hover one to see what analysed it);
          the opened analysis's are lit.
        </Text>
        {experiment && latestOf(listed, experiment).size === 0 && (
          <Text size="xs" c="yellow.8">{experiment} has no complete checkpoint listed here.</Text>
        )}
        <ExperimentTree listed={listed} pick={{ picked, onPicked: setPicked }} lit={open?.covered} analysed={at}
          selected={branch?.id ?? null} onSelected={onBranch} />
        {scope && (
          <Group gap={6} aria-label="Selected branch">
            <Text size="sm" c="dimmed">The latest of each and the rule pick in</Text>
            <Text size="sm" fw={600}>{nodeName(scope, names)}</Text>
            <Text size="sm" c="dimmed">({plural(scope.experiments.length, "run")})</Text>
            <Button size="compact-xs" variant="subtle" onClick={() => onBranch(null)}>Pick in every run</Button>
          </Group>
        )}
        {ruleShown && (
          <PickByRule listed={listed} rule={rule} experiments={ruleExperiments} matched={matched} onRule={setRule}
            onExperiments={setRuleExperiments} onPick={setPicked} />
        )}
        <Group>
          <Text size="sm" aria-label="Picked">{plural(picked.size, "checkpoint")} picked</Text>
          <Button size="xs" variant="light" onClick={() => setPicked(latestOfEach(listed, scope?.experiments))}>
            {scope ? `Pick the latest of each of its ${plural(scope.experiments.length, "run")}` : "Pick the latest of each"}
          </Button>
          <Button size="xs" variant="light" aria-expanded={ruleShown} onClick={() => setRuleShown((shown) => !shown)}>Pick by rule</Button>
          <Button size="xs" variant="subtle" onClick={() => setPicked(new Set())} disabled={picked.size === 0}>Clear picks</Button>
        </Group>
      </Stack>
      <Stack gap="xs" aria-label="Analyses">
        <Title order={4}>Analyses</Title>
        <Text size="xs" c="dimmed">
          Each analysis session file of the repository. The opened one is checked against the picked checkpoints (or the
          rule's) as a launch would be; its buttons open the mission builder on a new analysis mission.
        </Text>
        {analyses.error && <Text size="xs" c="red">its analyses could not be listed: {analyses.error.message}</Text>}
        {analyses.data && newestFirst.length === 0 && (
          <Text size="xs" c="dimmed">
            No analysis of these checkpoints found. Analyses launched before receipts named what they analyse are not found
            here; compare them on the Comparisons page.
          </Text>
        )}
        {toFetch.length > 0 && <NotFetched missions={toFetch} />}
        {summary.error && toFetch.length === 0 && (
          <Text size="xs" c="red">its analyses could not be compared: {summary.error.message}</Text>
        )}
        {newestFirst.length > 0 && !placed && !summary.error && <Text size="xs" c="dimmed">Reading its analyses…</Text>}
        {placed && placed.notes.length > 0 && (
          <Text size="xs" c="dimmed" aria-label="Results not placed">{placed.notes.join("; ")}</Text>
        )}
        {sessions.isPending ? <Text size="xs" c="dimmed">Loading…</Text> : cards.length === 0 ? (
          <Text size="sm" c="dimmed">No analysis session file in the repository yet: make one under a campaign's sessions.</Text>
        ) : (
          <Box mah={LONG_LIST_HEIGHT} style={{ overflowY: "auto" }}>
            <Stack gap="xs" role="list" aria-label="Analysis session files">
              {ordered.map((card) => (
                <Box key={card.file} role="listitem">
                  <Card card={card} open={open?.file === card.file} onOpen={() => setOpened(card.file)}
                    picked={picked} campaign={campaignNames.get(card.file) ?? null} mission={mission} picks={picks}
                    matching={matching} host={host} offerWhenItEnds={active} />
                </Box>
              ))}
            </Stack>
          </Box>
        )}
      </Stack>
      {(pending.length > 0 || running.error) && (
        <Stack gap={4} aria-label="Analyses not ended">
          <Title order={5}>Waiting or running</Title>
          {running.error && <Text size="xs" c="dimmed">whether its analyses are still running could not be looked up: {running.error.message}</Text>}
          <Group gap={6}>
            {pending.map((item) => (
              <AnchorLink key={item.mission} to="/launches/$launch" params={{ launch: item.mission }} size="xs" ff="monospace">
                {item.mission}
              </AnchorLink>
            ))}
          </Group>
        </Stack>
      )}
    </Stack>
  );
}

/** `experiment`: that experiment's newest checkpoint picked. */
export function LaunchAnalysisPage({ launch, experiment }: { launch: string; experiment?: string }) {
  const status = useMissionStatus(launch);
  const data = status.data;
  const active = data ? data.mission.active ?? false : false;
  return (
    <Stack>
      <BackLink to="/launches/$launch" params={{ launch }}>Back to launch {launch}</BackLink>
      <Title order={3} style={{ overflowWrap: "anywhere" }}>Analyse launch <Code fz="inherit">{launch}</Code></Title>
      {data ? <LaunchSummary data={data} />
        : status.error ? <Text size="xs" c="dimmed">its status could not be read: {status.error.message}</Text>
        : <Text size="xs" c="dimmed">Reading its status…</Text>}
      <CheckpointsRead mission={launch} experiments={data?.mission.experiment_count ?? null} host={data?.mission.launched_with_host ?? null}>
        {(listed) => (
          <Analysing listed={listed} host={data?.mission.launched_with_host ?? null} campaign={data?.mission.campaign ?? null}
            experiment={experiment} active={active} />
        )}
      </CheckpointsRead>
    </Stack>
  );
}
