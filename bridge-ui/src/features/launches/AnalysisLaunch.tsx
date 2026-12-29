/** What an analysis launch's page leads with (a launch whose every experiment analyses a checkpoint: the core's
 * `kind`): the line saying what it analysed, with which session file and where; and its results (`LaunchResults`):
 * the runs it read as a tree, each checkpoint it analyses on it from the moment the launch exists (where its
 * analysis stands, until it has results), and the charts of those selected. */

import { Group, Stack, Text, Title } from "@mantine/core";
import { Fragment } from "react";

import type { Model } from "../../api/models";
import { ago } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { StateBadge } from "../../ui/StateBadge";
import { TitledSection } from "../../ui/TitledSection";
import { launchPage, runPage } from "../home/pages";
import { plural } from "../missions/describe";
import { SessionLink } from "../missions/JobTree";
import { analysedCounts } from "./analysedGrid";
import { LaunchResults, useAnalysesOf } from "./AnalysisResultsPage";
import { attemptCount } from "./attempts";

type Status = Model<"MissionStatus">;

/** What `analysed` holds of a status (one from before it said so has none). */
const analysedOf = (data: Status) => data.analysed ?? {};

/** Under the title: each launch analysed (its page), how many of its runs and checkpoints, the analysis session
 * file, where it ran and when. */
export function AnalysedLine({ data }: { data: Status }) {
  const launch = data.mission;
  const sources = launch.source_missions ?? [];
  const { runs, iterations } = analysedCounts(analysedOf(data));
  return (
    <Text size="sm" c="dimmed" aria-label="What it analysed, with what, where">
      {sources.length > 0 && "analysed "}
      {sources.map((source, index) => (
        <Fragment key={source}>
          {index > 0 && ", "}
          <AnchorLink {...launchPage(source)} size="sm" ff="monospace" aria-label={`Analysed launch ${source}`}>{source}</AnchorLink>
        </Fragment>
      ))}
      {sources.length > 0 && " · "}
      {runs > 0 && `${plural(runs, "run")}${iterations > 0 ? ` × ${plural(iterations, "checkpoint")}` : ""} · `}
      {launch.one_session_file && <>with <SessionLink path={launch.one_session_file} /> · </>}
      on <b>{data.host.name}</b> ({data.host.transport}) · launched {ago(launch.created)} · {plural(attemptCount(launch), "attempt")}
      {launch.description ? ` · ${launch.description}` : ""}
    </Text>
  );
}

/** The other launches that analysed `source` with the session file this one ran, and the way to see them all
 * together; nothing when there is none (or the launch ran several files). */
function OtherAnalyses({ launch, source }: { launch: Model<"Mission">; source: string }) {
  const file = launch.one_session_file ?? null;
  const analyses = useAnalysesOf(source);
  const others = file === null ? [] : (analyses.data?.items ?? []).filter((item) => item.mission !== launch.mission && item.one_session_file === file);
  if (file === null || others.length === 0) return null;
  return (
    <Text size="xs" c="dimmed" aria-label={`Other analyses of ${source} with this file`}>
      {plural(others.length, "other launch", "other launches")} analysed it with this session file:{" "}
      <AnchorLink to="/launches/$launch/analysis/results" params={{ launch: source }} search={{ file }} size="xs">
        view their results together
      </AnchorLink>
    </Text>
  );
}

/** "Results": what the launch's analyses of each training launch recorded, on the tree of the runs it read (each
 * checkpoint it analyses there from the start, with where its analysis stands until it has results), and under them
 * every experiment of the launch that names no checkpoint, so each of its experiments is on the page. */
export function ItsResults({ data }: { data: Status }) {
  const launch = data.mission;
  const sources = launch.source_missions ?? [];
  const analysed = analysedOf(data);
  const others = data.experiments.filter((row) => !(row.name in analysed));
  const one = sources.length === 1 ? sources[0]! : null;
  return (
    <TitledSection title="Results">
      <Text size="sm" c="dimmed">Each outcome along training, of the checkpoints it analysed.</Text>
      {sources.length === 0 && (
        <Text size="sm">Its receipt does not name the launch it analysed, so its results cannot be drawn here: its run details compare its sessions.</Text>
      )}
      {sources.map((source) => (
        <Stack key={source} gap="xs">
          {one === null && <Title order={5} ff="monospace" style={{ overflowWrap: "anywhere" }}>{source}</Title>}
          <LaunchResults launch={source} file={launch.one_session_file ?? ""} analysis={launch.mission} status={data} />
          <OtherAnalyses launch={launch} source={source} />
        </Stack>
      ))}
      {others.length > 0 && (
        <Stack gap={4}>
          <Text size="sm" c="dimmed">
            {others.length < data.experiments.length ? "Its other experiments, whose checkpoint is not known:" : "Its experiments, whose checkpoints are not known:"}
          </Text>
          <Stack component="ul" role="list" aria-label="Experiments whose checkpoint is not known" gap={4} m={0} p={0} style={{ listStyle: "none" }}>
            {others.map((row) => (
              <Group key={row.name} component="li" gap="xs">
                <AnchorLink {...runPage(launch.mission, row.name)} size="sm" ff="monospace">{row.name}</AnchorLink>
                <StateBadge state={row.state} />
              </Group>
            ))}
          </Stack>
        </Stack>
      )}
    </TitledSection>
  );
}
