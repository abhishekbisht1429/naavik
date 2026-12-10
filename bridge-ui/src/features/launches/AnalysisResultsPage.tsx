/** One analysis's results over a training launch's checkpoints
 * (`/launches/$launch/analysis/results?file=`): which of the launches that
 * analysed with that session file are shown (by default all, a checkpoint
 * showing the newest's result; or those picked, kept in the address so
 * going back to an earlier analysis is one click), their results on the
 * checkpoint grid (a value per checkpoint, linking to the analysis
 * experiment, marked A/B to compare their recorded data), each metric
 * against the iteration of the checkpoint analysed (the Comparisons page's
 * Across checkpoints), and the same sessions opened on the Comparisons page. */

import { Button, Checkbox, Code, Group, Stack, Text, Title } from "@mantine/core";
import { useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import { ago } from "../../ui/format";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { AcrossCheckpointsSection } from "../comparisons/AcrossCheckpointsSection";
import { NotFetched } from "../comparisons/FetchMetrics";
import { type ComparisonSearch, comparisonQuery, missionsToFetch } from "../comparisons/search";
import { plural } from "../missions/describe";
import { markOf, toggledMark, type ExperimentRef } from "../sessionData/compare";
import { ResultsOf, ResultValue, useLaunchAnalyses } from "./AnalysisResults";
import { CheckpointGrid, CheckpointsRead, MarkedBar } from "./Checkpoints";

type Item = { mission: string; created?: string | null; description?: string | null };

/** The launches that analysed with the file, newest first, each with how
 * many checkpoints it analysed; those shown ticked. None ticked: all shown. */
function LaunchesShown({ launches, items, covered, chosen, onChosen }: {
  launches: string[];
  items: Map<string, Item>;
  covered: Map<string, number>;
  chosen: string[];
  onChosen: (next: string[]) => void;
}) {
  const toggle = (launch: string) =>
    onChosen(chosen.includes(launch) ? chosen.filter((each) => each !== launch) : launches.filter((each) => each === launch || chosen.includes(each)));
  return (
    <Stack gap={4} role="group" aria-label="Launches shown">
      <Text size="sm">
        {chosen.length === 0
          ? `All ${plural(launches.length, "launch", "launches")} that analysed with it; a checkpoint analysed by several shows the newest's result.`
          : `${plural(chosen.length, "launch", "launches")} of ${launches.length} shown.`}
        {chosen.length > 0 && (
          <>
            {" "}
            <Button size="compact-xs" variant="subtle" onClick={() => onChosen([])}>Show all</Button>
          </>
        )}
      </Text>
      {launches.map((launch) => {
        const item = items.get(launch);
        return (
          <Group key={launch} gap="xs" wrap="nowrap">
            <Checkbox size="xs" aria-label={`Show ${launch}`} checked={chosen.includes(launch)} onChange={() => toggle(launch)} />
            <AnchorLink to="/launches/$launch" params={{ launch }} size="xs" ff="monospace">{launch}</AnchorLink>
            <Text size="xs" c="dimmed">
              {item?.created ? `launched ${ago(item.created)} · ` : ""}{plural(covered.get(launch) ?? 0, "checkpoint")}
              {item?.description ? ` · ${item.description}` : ""}
            </Text>
          </Group>
        );
      })}
    </Stack>
  );
}

export function AnalysisResultsPage({ launch, file, launches: asked = [], onLaunches }: {
  launch: string;
  file: string;
  /** The launches shown; none: every one that analysed with `file`. */
  launches?: string[];
  onLaunches: (next: string[]) => void;
}) {
  const { analyses, newestFirst, summary, placed, pending } = useLaunchAnalyses(launch);
  const ofFile = useMemo(() => (placed?.results ?? []).filter((result) => result.file === file), [placed, file]);
  const withFile = useMemo(() => newestFirst.filter((mission) => ofFile.some((result) => result.mission === mission)), [newestFirst, ofFile]);
  const chosen = asked.filter((mission) => withFile.includes(mission));
  const shownLaunches = chosen.length ? chosen : withFile;
  const results = useMemo(() => ofFile.filter((result) => shownLaunches.includes(result.mission)), [ofFile, shownLaunches]);
  const covered = useMemo(() => {
    const count = new Map<string, Set<string>>();
    for (const result of ofFile) count.set(result.mission, (count.get(result.mission) ?? new Set()).add(`${result.iteration}@${result.sourceExperiment}`));
    return new Map([...count].map(([mission, keys]) => [mission, keys.size]));
  }, [ofFile]);
  const items = useMemo(() => new Map<string, Item>((analyses.data?.items ?? []).map((item) => [item.mission, item])), [analyses.data]);
  const [marked, setMarked] = useState<ExperimentRef[]>([]);
  // Exactly the sessions shown: those of `file`, in the launches shown.
  const search: ComparisonSearch = useMemo(() => ({
    mission: shownLaunches, experiment: [...new Set(results.map((result) => `${result.mission}/${result.experiment}`))],
    run: [], metric: [], seed_groups: true,
  }), [shownLaunches, results]);
  const compared = useDomain("/api/v1/comparisons/summary", { params: { query: comparisonQuery(search) } },
    { enabled: results.length > 0 });
  const toFetch = missionsToFetch(summary.error, newestFirst);
  let body;
  if (analyses.isPending || (newestFirst.length > 0 && !placed && !summary.error)) body = <Text size="sm" c="dimmed">Reading its analyses…</Text>;
  else if (analyses.error) body = <Text size="sm" c="red">its analyses could not be listed: {analyses.error.message}</Text>;
  else if (toFetch.length > 0) body = <NotFetched missions={toFetch} />;
  else if (summary.error) body = <Text size="sm" c="red">its analyses could not be compared: {summary.error.message}</Text>;
  else if (!summary.data || withFile.length === 0) body = <Text size="sm">No results of this analysis for this launch yet.</Text>;
  else {
    body = (
      <Stack gap="lg">
        <LaunchesShown launches={withFile} items={items} covered={covered} chosen={chosen} onChosen={onLaunches} />
        <Stack gap="xs" aria-label="Results on the checkpoints">
          <Title order={4}>On the checkpoints</Title>
          <ResultsOf summary={summary.data} results={results} file={file} newestFirst={newestFirst}>
            {(shown) => (
              <CheckpointsRead mission={launch}>
                {(listed) => (
                  <Stack gap="xs">
                    {marked.length > 0 && <MarkedBar marked={marked} onMarked={setMarked} />}
                    <CheckpointGrid listed={listed} rows={shown?.iterations}
                      cell={(key) => {
                        const result = shown?.cells.get(key);
                        return result && (
                          <ResultValue cell={result} mark={markOf(marked, result.result)}
                            onMark={() => setMarked(toggledMark(marked, { mission: result.result.mission, experiment: result.result.experiment }))} />
                        );
                      }} />
                  </Stack>
                )}
              </CheckpointsRead>
            )}
          </ResultsOf>
        </Stack>
        <Loading query={compared}>
          {(data) => <AcrossCheckpointsSection summary={data} search={search} />}
        </Loading>
        <Group>
          <ButtonLink to="/comparisons" search={search} variant="light" size="xs">Open these sessions in Comparisons</ButtonLink>
        </Group>
      </Stack>
    );
  }
  return (
    <Stack>
      <BackLink to="/launches/$launch/analysis" params={{ launch }}>Back to analysing {launch}</BackLink>
      <Title order={3} style={{ overflowWrap: "anywhere" }}>Results of <Code fz="inherit">{file}</Code></Title>
      <Text size="sm" c="dimmed">
        analysing the checkpoints of{" "}
        <AnchorLink to="/launches/$launch" params={{ launch }} size="sm" ff="monospace">{launch}</AnchorLink>
      </Text>
      {pending.length > 0 && (
        <Group gap={6} aria-label="Analyses not ended">
          <Text size="xs">Waiting or running, shown when they end:</Text>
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
