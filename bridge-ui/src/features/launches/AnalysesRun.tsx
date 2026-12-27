/** The analyses run on a training launch, newest first: a card per
 * analysis launch saying when it ran, its state, what it analysed with and
 * what, the mission file as it ran it (read when opened), and the way to
 * its results: its own page. */

import { Badge, Box, Group, Paper, Stack, Text } from "@mantine/core";
import { useState } from "react";

import type { Model } from "../../api/models";
import { ActionGlyph } from "../../ui/actionIcons";
import { ago } from "../../ui/format";
import { ButtonLink } from "../../ui/links";
import { plural } from "../missions/describe";
import { launchPage } from "../home/pages";
import type { RanAnalysis } from "./analysisCards";
import { showsItsResults } from "./analysisResults";
import type { AnalysedReading } from "./launchAnalyses";
import { StateBadge } from "../../ui/StateBadge";
import { LaunchLink, statesText } from "./Launches";
import { FileComparison } from "./MissionLaunches";
import { SessionLink } from "../missions/JobTree";

type Launch = Model<"Mission">;

/** What a card says of an analysis naming no checkpoint, by what is known of them. */
const NO_CHECKPOINTS: Record<AnalysedReading, string> = {
  read: "No results yet.",
  reading: "Reading what it analysed…",
  unreadable: "What it analysed could not be read.",
};

/** `live`: as its host says now, while it is queued or running; else `listed`, as last observed: its state
 * said only when final (one last seen running may have ended since). */
function RanCard({ ran, reading, live, listed, training }: {
  ran: RanAnalysis; reading: AnalysedReading; live?: Launch; listed?: Launch; training: string;
}) {
  const [fileOpen, setFileOpen] = useState(false);
  const analysed = ran.checkpoints.size > 0;
  const launch = live ?? listed;
  const state = live?.state ?? (listed?.state_is_final ? listed.state : null);
  const experiments = live ? statesText(live.experiment_states, live.experiment_count ?? null) : "";
  return (
    <Paper component="section" withBorder p="xs" aria-label={`Analysis launch ${ran.mission}`}>
      <Stack gap={6}>
        <Group gap="xs" justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
            <LaunchLink mission={ran.mission} />
            {state && <StateBadge state={state} />}
          </Group>
          {launch?.created && <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>launched {ago(launch.created)}</Text>}
        </Group>
        {launch?.description && <Text size="xs">{launch.description}</Text>}
        <Group gap={6}>
          <Text size="xs" c="dimmed">With</Text>
          {ran.files.length === 0 ? <Text size="xs" c="dimmed">a session file not known yet</Text>
            : ran.files.map((file) => <SessionLink key={file} path={file} size="xs" />)}
        </Group>
        <Text size="xs" c="dimmed">
          {analysed
            ? `Analysed ${plural(ran.checkpoints.size, "checkpoint")} of ${plural(ran.runs.size, "run")}${live ? " so far" : ""}.`
            : NO_CHECKPOINTS[reading]}
          {experiments && ` Its experiments: ${experiments}.`}
        </Text>
        <details onToggle={(event) => setFileOpen((event.currentTarget as HTMLDetailsElement).open)}>
          <summary><Text span size="xs">Mission YAML as it ran</Text></summary>
          {fileOpen && <Box pt={4}><FileComparison comparison={{ shown: ran.mission }} /></Box>}
        </details>
        {analysed && showsItsResults(launch) && (
          <Group gap="xs">
            <ButtonLink {...launchPage(ran.mission)} size="xs" variant="outline" leftSection={<ActionGlyph action="analyse" />}>
              View results
            </ButtonLink>
          </Group>
        )}
        {/* A launch whose own page does not show its results (it trains too, or does not say what it runs). */}
        {analysed && !showsItsResults(launch) && (
          <Group gap="xs">
            {ran.files.map((file) => (
              <ButtonLink key={file} to="/launches/$launch/analysis/results" params={{ launch: training }}
                search={{ file, launches: [ran.mission] }} size="xs" variant="outline" leftSection={<ActionGlyph action="analyse" />}
                aria-label={ran.files.length > 1 ? `View results of ${file}` : "View results"}>
                {ran.files.length > 1 ? `View results of ${file}` : "View results"}
              </ButtonLink>
            ))}
          </Group>
        )}
      </Stack>
    </Paper>
  );
}

/** `ran` newest first; `reading`: what is known of what they analysed; `launches` their listing (state, when);
 * `pending` those queued or running (their state looked up on their hosts). */
export function AnalysesRun({ ran, reading, launches, pending, training }: {
  ran: RanAnalysis[]; reading: AnalysedReading; launches: Launch[]; pending: Launch[]; training: string;
}) {
  const listed = new Map(launches.map((launch) => [launch.mission, launch]));
  const live = new Map(pending.map((launch) => [launch.mission, launch]));
  return (
    <Stack gap="xs" role="list" aria-label="Analyses run">
      {ran.map((each) => (
        <Box key={each.mission} role="listitem">
          <RanCard ran={each} reading={reading} training={training} live={live.get(each.mission)} listed={listed.get(each.mission)} />
        </Box>
      ))}
      {ran.length > 0 && pending.length > 0 && (
        <Badge size="xs" variant="light" color="gray" tt="none" w="fit-content">
          {plural(pending.length, "analysis", "analyses")} waiting or running: their results show as they end
        </Badge>
      )}
    </Stack>
  );
}
