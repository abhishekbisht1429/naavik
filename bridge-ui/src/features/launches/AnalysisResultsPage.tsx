/** An analysis's results over a training launch's checkpoints
 * (`/launches/$launch/analysis/results?file=&launches=`): "what did this
 * analysis find as the model trained?". One analysis launch's own page
 * (`launches` one), or every launch that analysed with that session file
 * together (none; several: those), each linked to its own; the runs shown
 * (by the settings they differ in), page-wide choices (the value of each
 * analysis, each run or seeds averaged, what colours the lines), and one
 * quantity at a time: a single value through training and its numbers; a quantity with an axis per run and at one point.
 * Every number is the core's (`naavik.presentation`); the page arranges. */

import { Button, Code, Group, Select, SegmentedControl, Stack, Text, Title } from "@mantine/core";
import { useMemo, useState } from "react";

import { type AnalysedRun, type AnalysisQuantities, type AnalysisSetting, useAnalysis } from "../../api/analysis";
import { useDomain } from "../../api/hooks";
import { ago } from "../../ui/format";
import { useKept } from "../../ui/kept";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { NotFetched } from "../comparisons/FetchMetrics";
import { missionsToFetch } from "../comparisons/search";
import { plural } from "../missions/describe";
import { analysesTree, listedTree } from "./analysedTree";
import type { Listed } from "./checkpointPicks";
import { CheckpointsRead } from "./Checkpoints";
import { type AxisKind, defaultAxis, nodeName, runsOfListing, type TreeNode } from "./experimentTree";
import { ExperimentTree } from "./ExperimentTree";
import { runAnalyses, runSettings, settingLabels } from "./resultsTable";
import { type ChartsAsking, ResultsCharts } from "./ResultsCharts";

/** At most this many analysis launches are read. */
const ANALYSES_READ = 200;
/** While analyses are still queued or running, how often they are looked up again (ms). */
const PENDING_REFRESH = 60_000;

type Launch = { mission: string; created?: string | null; description?: string | null };

/** The analyses shown: one (its own page, with the way to see it with the file's others), or several
 * together, each linked to its own page. */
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
        {shown.map((launch) => (
          <AnchorLink key={launch} to="/launches/$launch/analysis/results" params={{ launch: training }} search={{ file, launches: [launch] }}
            size="sm" ff="monospace" title={items.get(launch)?.created ? `launched ${ago(items.get(launch)!.created!)}` : undefined}>
            {launch}
          </AnchorLink>
        ))}
      </Group>
      <Text size="xs" c="dimmed">A checkpoint analysed by several shows the newest's result. Each opens on its own page.</Text>
    </Stack>
  );
}

/** The analyses' results: the launch's tree of runs read where it ran (the Analyse page's tree), their
 * analysed checkpoints picked on it, and the charts of those picked. */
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
}

/** The page's choices: the checkpoints picked on the tree (`listed`: the launch's listing; null, unread:
 * the runs analysed alone, `unread` saying why), how runs are drawn, and the charts. */
function ResultsOn({ measured, base, running, name, keptAs, listed, unread }: ResultsProps & { listed: Listed | null; unread?: string }) {
  const quantities = measured.quantities;
  const settings = measured.settings as AnalysisSetting[];
  const labels = useMemo(() => settingLabels(settings), [settings]);
  const analyses = useMemo(() => runAnalyses(measured.runs as AnalysedRun[], settings), [measured.runs, settings]);
  const tree = useMemo(() => (listed ? listedTree(runsOfListing(listed), analyses, settings) : analysesTree(analyses, settings, name, keptAs)),
    [listed, analyses, settings, name, keptAs]);
  // Nothing picked at first: the charts wait for checkpoints picked on the tree.
  const [picked, setPicked] = useKept<Set<string>>(`results-picked:${keptAs}`, () => new Set());
  const [branch, setBranch] = useState<TreeNode | null>(null);
  // A branch with no analysed checkpoint under it stays closed: nothing in it can be picked.
  const unanalysed = useMemo(() => {
    const analysedRuns = new Set([...tree.pickable].map((key) => key.slice(key.indexOf("@") + 1)));
    return (node: TreeNode) => (node.runs.some((run) => analysedRuns.has(run)) ? null : "none analysed");
  }, [tree.pickable]);
  // Along training, the stretches with nothing analysed between analysed checkpoints are folded.
  const folding = useMemo(() => ({ kept: (run: string, iteration: number) => tree.pickable.has(`${iteration}@${run}`) }), [tree.pickable]);
  const pickedCount = [...picked].filter((key) => tree.pickable.has(key)).length;
  // Placed by share of training when the runs trained for different lengths (the tree's dots and the charts alike),
  // and only when the analyses say how long their runs trained: the charts place them by that, not by the listing.
  const shareRefused = useMemo(() => ((measured.runs as AnalysedRun[]).some((run) => run.total_iterations != null) ? null
    : "the analyses do not record how long their runs trained"), [measured.runs]);
  const [keptAlong, setAlong] = useKept<AxisKind>(`results-along:${keptAs}`, () => defaultAxis(tree.runs));
  const along: AxisKind = shareRefused ? "iteration" : keptAlong;
  const varied = useMemo(() => runSettings(settings).filter((setting) => setting.values.length > 1), [settings]);
  const own = useMemo(() => settings.filter((setting) => setting.of === "analysis" && setting.values.length > 1), [settings]);
  const seeds = varied.some((setting) => setting.seed);
  const colours = [...own, ...varied].filter((setting) => !setting.seed);
  const [averaged, setAveraged] = useState(false);
  const [colourPicked, setColourPicked] = useState<string | null>(null);
  // Lines open coloured by the varied setting with the fewest values.
  const colourBy = colourPicked !== null && colours.some((setting) => setting.name === colourPicked) ? colourPicked
    : [...colours].sort((a, b) => a.values.length - b.values.length)[0]?.name ?? null;
  const order = useMemo(() => [...own, ...runSettings(settings)].map((setting) => setting.name), [own, settings]);
  if (quantities.length === 0) return <Text size="sm">These analyses recorded nothing to show yet.</Text>;
  const asking: ChartsAsking = { base: { ...base, seed_groups: averaged, along }, quantities, analyses, tree, picked, settings, order, colourBy, running };
  const scope = branch && branch.depth > 0 ? branch : null;
  const inScope = (key: string) => !scope || scope.runs.includes(key.slice(key.indexOf("@") + 1));
  return (
    <Stack gap="lg">
      <Stack gap="xs" p="sm" style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8 }}>
        <Group justify="space-between" align="baseline">
          <Title order={5}>Runs</Title>
          <Text size="xs" c="dimmed" aria-label="How many picked">{pickedCount} of {plural(tree.pickable.size, "analysed checkpoint")} picked</Text>
        </Group>
        {unread && <Text size="xs" c="dimmed">{unread}</Text>}
        <ExperimentTree runs={tree.runs} pick={{ picked, onPicked: setPicked, pickable: tree.pickable }} along={{ kind: along, onKind: setAlong, shareRefused }} locked={unanalysed} fold={folding}
          selected={branch?.id ?? null} onSelected={setBranch} />
        {tree.unlisted.length > 0 && (
          <Text size="xs" c="dimmed">
            {plural(tree.unlisted.length, "run analysis", "run analyses")} of runs the launch's listing does not have (another launch's, or
            since removed) are rows of their own, at the end.
          </Text>
        )}
        <Group gap="xs">
          <Button size="compact-xs" variant="light" onClick={() => setPicked(new Set([...picked, ...[...tree.pickable].filter(inScope)]))}>
            {scope ? `Pick every analysed checkpoint of ${nodeName(scope, tree.runs.names)}` : "Pick every analysed checkpoint"}
          </Button>
          <Button size="compact-xs" variant="subtle" disabled={pickedCount === 0}
            onClick={() => setPicked(new Set([...picked].filter((key) => !inScope(key))))}>
            {scope ? `Clear the picks of ${nodeName(scope, tree.runs.names)}` : "Clear the picks"}
          </Button>
        </Group>
        <Group gap="lg" align="end">
          {seeds && (
            <Stack gap={2}>
              <Text size="xs" fw={500}>Training runs</Text>
              <SegmentedControl size="xs" aria-label="Training runs" value={averaged ? "averaged" : "each"} onChange={(value) => setAveraged(value === "averaged")}
                data={[{ value: "each", label: "each run" }, { value: "averaged", label: "runs that differ only in seed, averaged" }]} />
            </Stack>
          )}
          {colours.length > 1 && (
            <Select size="xs" label="Colour lines by" aria-label="Colour lines by" w={180} allowDeselect={false}
              data={colours.map((setting) => ({ value: setting.name, label: labels.get(setting.name) ?? setting.name }))}
              value={colourBy} onChange={setColourPicked} />
          )}
        </Group>
      </Stack>
      {pickedCount === 0
        ? <Text size="sm" c="dimmed" role="status">Pick checkpoints on the tree to see their results: click an analysed one, drag across several, or pick every analysed checkpoint.</Text>
        : <ResultsCharts asking={asking} keptAs={keptAs} />}
      {measured.notes.length > 0 && (
        <Stack gap={2} aria-label="Notes">
          {measured.notes.map((note) => <Text key={note} size="xs" c="dimmed">{note}</Text>)}
        </Stack>
      )}
    </Stack>
  );
}

export function AnalysisResultsPage({ launch, file, launches: asked = [] }: {
  launch: string;
  file: string;
  /** The analysis launches shown: one, its own page; none, every one that analysed with `file`. */
  launches?: string[];
}) {
  const analyses = useDomain("/api/v1/missions", { params: { query: { analysing: launch, limit: ANALYSES_READ } } });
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
  let body;
  if (analyses.isPending) body = <Text size="sm" c="dimmed">Finding its analyses…</Text>;
  else if (analyses.error) body = <Text size="sm" c="red">its analyses could not be listed: {analyses.error.message}</Text>;
  else if (newestFirst.length === 0) body = <Text size="sm">No results of this analysis for this launch yet.</Text>;
  else if (toFetch.length > 0) body = <NotFetched missions={toFetch} />;
  else if (measured.error && !measured.waiting) {
    body = /analysed|ran/.test(measured.error.message)
      ? <Text size="sm">No results of this analysis for this launch yet. <Text span size="xs" c="dimmed">({measured.error.message})</Text></Text>
      : <Text size="sm" c="red">its analyses could not be read: {measured.error.message}</Text>;
  } else if (chosen.length > 0 && chosenMeasured.error && !chosenMeasured.waiting) {
    body = <Text size="sm" c="red">the launches chosen could not be read: {chosenMeasured.error.message}</Text>;
  } else if (!shownMeasured.data) {
    body = <Text size="sm" c="dimmed">{measured.slow ? `Reading the analyses of ${plural(newestFirst.length, "launch", "launches")} (the first time after the bridge starts, every analysis is read once)…` : "Reading its analyses…"}</Text>;
  } else {
    body = (
      <Stack gap="md">
        <ShownAnalyses training={launch} file={file} launches={withFile} items={items} own={own} shown={shown} />
        <Results key={chosen.join(" ")} training={launch} measured={shownMeasured.data} base={{ mission: shown, analysis }} running={pending.length > 0}
          name={own ?? file} keptAs={`results:${launch}:${file}:${chosen.join(",")}`} />
        <Group>
          <ButtonLink to="/comparisons" search={{ mission: shown, run: [], metric: [], seed_groups: true }} variant="light" size="xs">
            {own === null ? "Open these launches in Comparisons" : "Open this launch in Comparisons"}
          </ButtonLink>
        </Group>
      </Stack>
    );
  }
  return (
    <Stack>
      <BackLink to="/launches/$launch/analysis" params={{ launch }}>Back to analysing {launch}</BackLink>
      <Title order={3} style={{ overflowWrap: "anywhere" }}>
        Analysis results · <Code fz="inherit">{chosen.length === 1 ? chosen[0] : file}</Code>
      </Title>
      <Text size="sm" c="dimmed">
        {chosen.length === 1 && <>with <Code fz="inherit">{file}</Code>{" "}</>}
        of the training{" "}
        <AnchorLink to="/launches/$launch" params={{ launch }} size="sm" ff="monospace">{launch}</AnchorLink>
        {shownMeasured.data ? ` · ${plural(shownMeasured.data.runs.length, "run")} analysed` : ""}
      </Text>
      {pending.length > 0 && (
        <Group gap={6} aria-label="Analyses not ended">
          <Text size="xs">Waiting or running, shown as they end:</Text>
          {pending.map((item) => (
            <AnchorLink key={item.mission} to="/launches/$launch" params={{ launch: item.mission }} size="xs" ff="monospace">
              {item.mission}
            </AnchorLink>
          ))}
        </Group>
      )}
      {body}
    </Stack>
  );
}
