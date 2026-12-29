/** An analysis's results over a training launch's checkpoints: "what did this
 * analysis find as the model trained?". One analysis launch's results are a
 * part of that launch's own page (`LaunchResults`); this page
 * (`/launches/$launch/analysis/results?file=&launches=`) is of every launch
 * that analysed with that session file together (none asked; several: those),
 * each linked to its own page, and leads to that page when there is but one
 * analysis launch to show; the runs shown
 * (by the settings they differ in), page-wide choices (the value of each
 * analysis, each run or seeds averaged, what colours the lines), and one
 * quantity at a time: a single value through training and its numbers; a quantity with an axis per run and at one point.
 * Every number is the core's (`naavik.presentation`); the page arranges. */

import { ActionIcon, Code, Group, Menu, Stack, Text, TextInput, Title, Tooltip } from "@mantine/core";
import { IconCopy, IconPlus } from "@tabler/icons-react";
import { Navigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";

import { type AnalysedRun, type AnalysisQuantities, type AnalysisSetting, useAnalysis } from "../../api/analysis";
import { useDomain } from "../../api/hooks";
import { ago } from "../../ui/format";
import { useKept, useKeptCopy } from "../../ui/kept";
import { SlideIn, TabStrip, useSlideFrom } from "../../ui/TabStrip";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { NotFetched } from "../comparisons/FetchMetrics";
import { comparisonSearch, missionsToFetch } from "../comparisons/search";
import { plural } from "../missions/describe";
import { AnalysesStanding, RunsBox } from "./AnalysesStanding";
import { showsItsResults } from "./analysisResults";
import { analysesTree, listedTree, type Standing, withStanding } from "./analysedTree";
import type { Listed } from "./checkpointSelection";
import { CheckpointsRead } from "./Checkpoints";
import { type AxisKind, defaultAxis, runsOfListing, type TreeNode } from "./experimentTree";
import { ExperimentTree } from "./ExperimentTree";
import { runAnalyses, runSettings, settingLabels } from "./resultsTable";
import { ResultsSelection, type SelectionShared } from "./ResultsSelection";
import { InMission } from "../comparisons/overview/InMission";
import { launchPage } from "../home/pages";
import { SessionLink } from "../missions/JobTree";

/** At most this many analysis launches are read. */
const ANALYSES_READ = 200;
/** While analyses are still queued or running, how often they are looked up again (ms). */
const PENDING_REFRESH = 60_000;

type Launch = { mission: string; created?: string | null; description?: string | null; launched_file?: string | null; kind?: string | null };

/** The analyses shown: one (a launch whose own page does not show its results, with the way to see it with the
 * file's others), or several together, each linked to where its own results are. */
function ShownAnalyses({ training, file, launches, items, own, shown }: {
  training: string; file: string; launches: string[]; items: Map<string, Launch>; own: string | null; shown: string[];
}) {
  if (own !== null) {
    const item = items.get(own);
    const others = launches.filter((launch) => launch !== own).length;
    return (
      <Group gap="xs" aria-label="Analyses shown">
        <Text size="sm">
          {item?.created ? `Launched ${ago(item.created)}` : "This analysis"}{item?.description ? ` · ${item.description}` : ""}
        </Text>
        {others > 0 && (
          <ButtonLink to="/launches/$launch/analysis/results" params={{ launch: training }} search={{ file }} size="compact-xs" variant="light">
            {`Show together with the ${plural(others, "other analysis", "other analyses")} with this file`}
          </ButtonLink>
        )}
      </Group>
    );
  }
  return (
    <Stack gap={2} aria-label="Analyses shown">
      <Group gap={6}>
        <Text size="sm">{`${shown.length} analyses with this file, together:`}</Text>
        {shown.map((launch) => {
          const title = items.get(launch)?.created ? `launched ${ago(items.get(launch)!.created!)}` : undefined;
          return showsItsResults(items.get(launch))
            ? <AnchorLink key={launch} {...launchPage(launch)} size="sm" ff="monospace" title={title}>{launch}</AnchorLink>
            : (
              <AnchorLink key={launch} to="/launches/$launch/analysis/results" params={{ launch: training }} search={{ file, launches: [launch] }}
                size="sm" ff="monospace" title={title}>
                {launch}
              </AnchorLink>
            );
        })}
      </Group>
      <Text size="xs" c="dimmed">A checkpoint analysed by several shows the newest's result. Each opens on its own page.</Text>
    </Stack>
  );
}

/** The analyses' results: the launch's tree of runs read where it ran (the Analyse page's tree), their
 * analysed checkpoints selected on it, and the charts of those selected. */
function Results(props: ResultsProps & { training: string }) {
  const { training, ...rest } = props;
  return (
    <CheckpointsRead mission={training}
      unread={(error) => <ResultsOn {...rest} listed={null} unread={`its checkpoints could not be listed (${error.message}): the runs analysed are shown alone`} />}>
      {(listed) => <ResultsOn {...rest} listed={listed} />}
    </CheckpointsRead>
  );
}

interface ResultsProps {
  measured: AnalysisQuantities; base: { mission: string[]; analysis?: string }; running: boolean;
  /** What the tree's root is called without the launch's listing, and what the page's state is kept under
   * (one per set of analyses shown). */
  name: string; keptAs: string;
  /** Every analysed checkpoint is selected when first shown (one analysis launch's results on its own page: all
   * it analysed is what is looked at there); else none is. */
  allFirst?: boolean;
  /** Where the launch's analyses stand (one analysis launch's results on its own page): those without results are
   * marked on the tree, and counted under it. */
  standing?: Standing;
}

/** The page's choices: the checkpoints selected on the tree (`listed`: the launch's listing; null, unread:
 * the runs analysed alone, `unread` saying why), how runs are drawn, and the charts. */
/** A selection of the page, as listed in its tabs: what it is called. */
interface SelectionTab {
  id: string;
  name: string;
}

function ResultsOn({ measured, base, running, name, keptAs, allFirst = false, standing, listed, unread }: ResultsProps & { listed: Listed | null; unread?: string }) {
  // A recorded table has no value per run: it is no measure of a chart here.
  const quantities = useMemo(() => measured.quantities.filter((each) => each.kind !== "table"), [measured.quantities]);
  const tables = useMemo(() => measured.quantities.filter((each) => each.kind === "table").map((each) => each.name), [measured.quantities]);
  const settings = measured.settings as AnalysisSetting[];
  const labels = useMemo(() => settingLabels(settings), [settings]);
  const analyses = useMemo(() => runAnalyses(measured.runs as AnalysedRun[], settings), [measured.runs, settings]);
  const { tree, marks, analysing } = useMemo(() => {
    const made = listed ? listedTree(runsOfListing(listed), analyses, settings) : analysesTree(analyses, settings, name, keptAs);
    return standing ? withStanding(made, standing) : { tree: made, marks: undefined, analysing: undefined };
  }, [listed, analyses, settings, name, keptAs, standing]);
  // A branch with no analysed checkpoint under it (nor one whose analysis is on its way) stays closed: nothing in it
  // can be selected.
  const unanalysed = useMemo(() => {
    const analysedRuns = new Set([...tree.selectable, ...(analysing ?? [])].map((key) => key.slice(key.indexOf("@") + 1)));
    return (node: TreeNode) => (node.runs.some((run) => analysedRuns.has(run)) ? null : "none analysed");
  }, [tree.selectable, analysing]);
  // Along training, the stretches with nothing analysed between analysed checkpoints are folded.
  const folding = useMemo(() => ({ kept: (run: string, iteration: number) => tree.selectable.has(`${iteration}@${run}`) || (analysing?.has(`${iteration}@${run}`) ?? false) }),
    [tree.selectable, analysing]);
  // Placed by share of training when the runs trained for different lengths (the tree's dots and the charts alike),
  // and only when the analyses say how long their runs trained: the charts place them by that, not by the listing.
  const shareRefused = useMemo(() => ((measured.runs as AnalysedRun[]).some((run) => run.total_iterations != null) ? null
    : "the analyses do not record how long their runs trained"), [measured.runs]);
  const [keptAlong, setAlong] = useKept<AxisKind>(`results-along:${keptAs}`, () => defaultAxis(tree.runs));
  const along: AxisKind = shareRefused ? "iteration" : keptAlong;
  const varied = useMemo(() => runSettings(settings).filter((setting) => setting.values.length > 1), [settings]);
  const own = useMemo(() => settings.filter((setting) => setting.of === "analysis" && setting.values.length > 1), [settings]);
  const seeds = varied.some((setting) => setting.seed);
  const colours = useMemo(() => [...own, ...varied].filter((setting) => !setting.seed), [own, varied]);
  // What a chart's lines can be coloured by; each opens coloured by the varied setting with the fewest values.
  const colouring = useMemo(() => ({
    options: colours.map((setting) => ({ value: setting.name, label: labels.get(setting.name) ?? setting.name })),
    first: [...colours].sort((a, b) => a.values.length - b.values.length)[0]?.name ?? null,
  }), [colours, labels]);
  const order = useMemo(() => [...own, ...runSettings(settings)].map((setting) => setting.name), [own, settings]);
  // The selections: each its own selected checkpoints and charts, one shown at a time (only it asks for data).
  const [tabs, setTabs] = useKept<SelectionTab[]>(`results-selections:${keptAs}`, () => [{ id: "1", name: "Selection 1" }]);
  const [openId, setOpenId] = useKept<string>(`results-selection-open:${keptAs}`, "1");
  const [renaming, setRenaming] = useState<string | null>(null);
  const copyKept = useKeptCopy();
  const open = tabs.find((each) => each.id === openId) ?? tabs[0]!;
  const slideFrom = useSlideFrom(tabs.map((each) => each.id), open.id);
  if (quantities.length === 0) {
    return <Text size="sm">{tables.length > 0 ? `These analyses recorded only tables, shown on each analysis's own page: ${tables.join(", ")}` : "These analyses recorded nothing to show yet."}</Text>;
  }
  const keptOf = (id: string) => `${keptAs}#${id}`;
  const nameOf = (id: string) => tabs.find((each) => each.id === id)?.name ?? "";
  /** A new selection after the others: empty, or a copy of `of` (its selected checkpoints and charts). */
  const add = (of: string | null) => {
    const id = String(Math.max(0, ...tabs.map((each) => Number(each.id))) + 1);
    if (of !== null) copyKept(keptOf(of), keptOf(id));
    setTabs([...tabs, { id, name: of !== null ? `${nameOf(of)} (copy)` : `Selection ${id}` }]);
    setOpenId(id);
  };
  const close = (id: string) => {
    const at = tabs.findIndex((each) => each.id === id);
    const rest = tabs.filter((each) => each.id !== id);
    setTabs(rest);
    if (id === open.id) setOpenId(rest[Math.min(at, rest.length - 1)]!.id);
  };
  const closeOthers = (id: string) => {
    setTabs(tabs.filter((each) => each.id === id));
    setOpenId(id);
  };
  const shared: SelectionShared = {
    asking: { base: { ...base, along, seed_groups: false }, quantities, tables, analyses, tree, settings, order, colouring, running },
    tree, along: { kind: along, onKind: setAlong, shareRefused }, locked: unanalysed, fold: folding, seeds, unread,
    // The selection the page opens with: one added later starts with nothing selected, as any does.
    allFirst: allFirst && open.id === "1",
    marks, standing: standing && <AnalysesStanding standing={standing} />,
  };
  return (
    <Stack gap="sm">
      <TabStrip label="Selections" active={open.id} maxTitleWidth={200}
        onSelect={(id) => { setOpenId(id); setRenaming(null); }}
        onClose={close} onTitleDoubleClick={setRenaming}
        tabs={tabs.map((each) => ({
          id: each.id, title: each.name, closable: tabs.length > 1,
          editor: renaming === each.id ? (
            <TextInput size="xs" aria-label={`Name of ${each.name}`} defaultValue={each.name} autoFocus w={180}
              onBlur={(event) => rename(each.id, event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") rename(each.id, event.currentTarget.value);
                if (event.key === "Escape") setRenaming(null);
              }} />
          ) : undefined,
          extra: (
            <Tooltip label="Duplicate: a new selection with the same checkpoints and charts" withinPortal>
              <ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Duplicate ${each.name}`} onClick={() => add(each.id)}>
                <IconCopy size={12} />
              </ActionIcon>
            </Tooltip>
          ),
        }))}
        menu={(id) => (
          <>
            <Menu.Item onClick={() => setRenaming(id)}>Rename</Menu.Item>
            <Menu.Item onClick={() => add(id)}>Duplicate</Menu.Item>
            <Menu.Item disabled={tabs.length === 1} onClick={() => close(id)}>Close</Menu.Item>
            <Menu.Item disabled={tabs.length === 1} onClick={() => closeOthers(id)}>Close others</Menu.Item>
          </>
        )}
        actions={(
          <Tooltip label="Add a new selection of analysed checkpoints" withinPortal>
            <ActionIcon variant="subtle" size="sm" aria-label="Add a new selection of analysed checkpoints" onClick={() => add(null)}>
              <IconPlus size={16} />
            </ActionIcon>
          </Tooltip>
        )} />
      <SlideIn key={open.id} from={slideFrom}>
        <ResultsSelection key={keptOf(open.id)} shared={shared} keptAs={keptOf(open.id)} />
      </SlideIn>
      {measured.notes.length > 0 && (
        <Stack gap={2} aria-label="Notes">
          {measured.notes.map((note) => <Text key={note} size="xs" c="dimmed">{note}</Text>)}
        </Stack>
      )}
    </Stack>
  );

  function rename(id: string, next: string) {
    const named = next.trim();
    if (named) setTabs((now) => now.map((each) => (each.id === id ? { ...each, name: named } : each)));
    setRenaming(null);
  }
}

/** The launches analysing `launch` (newest first, as the bridge lists them). */
export function useAnalysesOf(launch: string) {
  return useDomain("/api/v1/missions", { params: { query: { analysing: launch, limit: ANALYSES_READ } } });
}

/** What a training launch's analyses with a session file recorded, read: the launches analysing `launch`, those not
 * ended yet, and what those `asked` for measured (none asked, or none of them with results: every launch that
 * analysed with `file`). */
function useResultsRead(launch: string, file: string, asked: string[]) {
  const analyses = useAnalysesOf(launch);
  const newestFirst = useMemo(() => (analyses.data?.items ?? []).map((item) => item.mission), [analyses.data]);
  // Analyses still queued or running: looked up on their hosts, apart, so the results do not wait for it.
  const running = useDomain(
    "/api/v1/missions",
    { params: { query: { analysing: launch, active: true, limit: ANALYSES_READ } } },
    { enabled: newestFirst.length > 0, refetchInterval: (query) => ((query.state.data?.items.length ?? 0) > 0 ? PENDING_REFRESH : false) },
  );
  const pending = running.data?.items ?? [];
  const analysis = file || undefined;
  // What every launch of the file measured: the launches to choose from, the runs and their settings.
  const measured = useAnalysis("/api/v1/presentation/analysis/quantities",
    { params: { query: { mission: newestFirst, seed_groups: false, analysis } } }, { enabled: newestFirst.length > 0, running: pending.length > 0 });
  const withFile = useMemo(() => newestFirst.filter((mission) => measured.data?.launches.includes(mission)), [newestFirst, measured.data]);
  const chosen = asked.filter((mission) => withFile.includes(mission));
  // The chosen launches' own runs and settings (of every launch: values none of them has, matching nothing).
  const chosenMeasured = useAnalysis("/api/v1/presentation/analysis/quantities",
    { params: { query: { mission: chosen, seed_groups: false, analysis } } }, { enabled: chosen.length > 0, running: pending.length > 0 });
  const shownMeasured = chosen.length > 0 ? chosenMeasured : measured;
  const shown = chosen.length ? chosen : withFile;
  // One analysis's own page (also when it is the file's only one).
  const own = shown.length === 1 ? shown[0]! : null;
  const items = useMemo(() => new Map<string, Launch>((analyses.data?.items ?? []).map((item) => [item.mission, item])), [analyses.data]);
  const toFetch = missionsToFetch(measured.error, newestFirst);
  return { analyses, newestFirst, pending, analysis, measured, withFile, chosen, chosenMeasured, shownMeasured, shown, own, items, toFetch };
}

type ResultsRead = ReturnType<typeof useResultsRead>;

/** What is said in place of the results while there are none to draw: they are still read, could not be, or
 * are not there yet (`nothing`: how that is said); null once they are read. */
function notRead({ analyses, newestFirst, toFetch, measured, chosen, chosenMeasured, shownMeasured }: ResultsRead, nothing: string) {
  if (analyses.isPending) return <Text size="sm" c="dimmed">Finding its analyses…</Text>;
  if (analyses.error) return <Text size="sm" c="red">its analyses could not be listed: {analyses.error.message}</Text>;
  if (newestFirst.length === 0) return <Text size="sm">{nothing}</Text>;
  if (toFetch.length > 0) return <NotFetched missions={toFetch} />;
  if (measured.error && !measured.waiting) {
    return /analysed|ran/.test(measured.error.message)
      ? <Text size="sm">{nothing} <Text span size="xs" c="dimmed">({measured.error.message})</Text></Text>
      : <Text size="sm" c="red">its analyses could not be read: {measured.error.message}</Text>;
  }
  if (chosen.length > 0 && chosenMeasured.error && !chosenMeasured.waiting) {
    return <Text size="sm" c="red">the launches chosen could not be read: {chosenMeasured.error.message}</Text>;
  }
  if (!shownMeasured.data) {
    return <Text size="sm" c="dimmed">{measured.slow ? `Reading the analyses of ${plural(newestFirst.length, "launch", "launches")} (the first time after the bridge starts, every analysis is read once)…` : "Reading its analyses…"}</Text>;
  }
  return null;
}

/** What is kept of the results of `launch`'s analyses with `file` shown for the launches `chosen`: the same
 * wherever they are drawn (their page, an analysis launch's own). */
const keptResults = (launch: string, file: string, chosen: string[]) => `results:${launch}:${file}:${chosen.join(",")}`;

/** The runs an analysis launch reads while it has no results to draw: the training launch's tree, each checkpoint
 * it analyses marked with where its analysis stands, and what is said in the charts' place (`said`). */
function NotRecordedYet({ standing, said }: { standing: Standing; said: ReactNode }) {
  const line = <AnalysesStanding standing={standing} />;
  return (
    <Stack gap="lg">
      <CheckpointsRead mission={standing.source}
        unread={(error) => <RunsBox><Text size="xs" c="dimmed">its checkpoints could not be listed ({error.message})</Text>{line}</RunsBox>}>
        {(listed) => <StandingTree listed={listed} standing={standing} line={line} />}
      </CheckpointsRead>
      {said}
    </Stack>
  );
}

function StandingTree({ listed, standing, line }: { listed: Listed; standing: Standing; line: ReactNode }) {
  const { tree, marks, analysing } = useMemo(() => withStanding(listedTree(runsOfListing(listed), [], []), standing), [listed, standing]);
  // Along training, the stretches between the checkpoints it analyses are folded, as once it has results.
  const fold = useMemo(() => ({ kept: (run: string, iteration: number) => analysing.has(`${iteration}@${run}`) }), [analysing]);
  return (
    <RunsBox>
      <ExperimentTree runs={tree.runs} marks={marks} fold={analysing.size > 0 ? fold : undefined} />
      {line}
    </RunsBox>
  );
}

/** One analysis launch's results, as a part of that launch's own page: what `analysis` recorded of the training
 * launch `launch` with the session file `file` (none: whatever it ran), every checkpoint it analysed selected at
 * first. `status`: the launch's, so the runs it reads are drawn from the moment it exists, each checkpoint whose
 * analysis has no results marked with where it stands; without it, one line while it has recorded nothing. */
export function LaunchResults({ launch, file, analysis, status }: {
  launch: string; file: string; analysis: string; status?: { analysed?: Standing["analysed"]; experiments: Standing["experiments"] };
}) {
  const read = useResultsRead(launch, file, [analysis]);
  const analysed = status?.analysed;
  const experiments = status?.experiments;
  const standing = useMemo<Standing | undefined>(() => (analysed && experiments ? { mission: analysis, source: launch, analysed, experiments } : undefined),
    [analysis, launch, analysed, experiments]);
  const nothing = "This launch has recorded nothing yet.";
  // Results there may be of the file's other launches alone: nothing of this one, then.
  const said = notRead(read, nothing) ?? (read.chosen.length === 0 ? <Text size="sm">{nothing}</Text> : null);
  if (said) return standing ? <NotRecordedYet standing={standing} said={said} /> : said;
  return (
    <Results training={launch} measured={read.shownMeasured.data!} base={{ mission: read.chosen, analysis: read.analysis }}
      running={read.pending.length > 0} name={analysis} keptAs={keptResults(launch, file, read.chosen)} allFirst standing={standing} />
  );
}

export function AnalysisResultsPage({ launch, file, launches: asked = [] }: {
  launch: string;
  file: string;
  /** The analysis launches shown: one, its own page; none, every one that analysed with `file`. */
  launches?: string[];
}) {
  const read = useResultsRead(launch, file, asked);
  const { newestFirst, pending, analysis, withFile, chosen, shownMeasured, shown, own, items } = read;
  // The analysis mission file the launches shown are of (the overview's name for the analysis; `file` is the session
  // file they ran): those shown, else every one analysing this launch, when they are of one.
  const missionFiles = new Set((shown.length ? shown : newestFirst).map((mission) => items.get(mission)?.launched_file ?? null));
  const analysisMission = missionFiles.size === 1 ? [...missionFiles][0] ?? undefined : undefined;
  // One analysis launch to show, whose own page shows its results: that page is where they are (what is selected
  // and charted is kept under the same key there).
  const onItsPage = asked.length === 1 ? asked[0]! : own;
  if (onItsPage !== null && showsItsResults(items.get(onItsPage))) return <Navigate {...launchPage(onItsPage)} replace />;
  const body = notRead(read, "No results of this analysis for this launch yet.") ?? (
    <Stack gap="md">
      <ShownAnalyses training={launch} file={file} launches={withFile} items={items} own={own} shown={shown} />
      <Results key={chosen.join(" ")} training={launch} measured={shownMeasured.data!} base={{ mission: shown, analysis }} running={pending.length > 0}
        name={own ?? file} keptAs={keptResults(launch, file, chosen)} />
      <Group>
        <ButtonLink to="/comparisons" search={comparisonSearch({ mission: shown })} variant="light" size="xs">
          {own === null ? "Open these launches in Comparisons" : "Open this launch in Comparisons"}
        </ButtonLink>
      </Group>
    </Stack>
  );
  return (
    <Stack>
      <BackLink {...launchPage(launch)} parentNamed>Back to launch {launch}</BackLink>
      <Title order={3} style={{ overflowWrap: "anywhere" }}>
        Analysis results · <Code fz="inherit">{chosen.length === 1 ? chosen[0] : file}</Code>
      </Title>
      <Text size="sm" c="dimmed">
        {chosen.length === 1 && file && <>with <SessionLink path={file} />{" "}</>}
        of the training{" "}
        <AnchorLink {...launchPage(launch)} size="sm" ff="monospace">{launch}</AnchorLink>
        {shownMeasured.data ? ` · ${plural(shownMeasured.data.runs.length, "run")} analysed` : ""}
      </Text>
      <InMission launch={launch} analysis={analysisMission} />
      {pending.length > 0 && (
        <Group gap={6} aria-label="Analyses not ended">
          <Text size="xs">Waiting or running, shown as they end:</Text>
          {pending.map((item) => (
            <AnchorLink key={item.mission} {...launchPage(item.mission)} size="xs" ff="monospace">
              {item.mission}
            </AnchorLink>
          ))}
        </Group>
      )}
      {body}
    </Stack>
  );
}
