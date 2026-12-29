/** Where a launch or an experiment sits in its mission, for the pages that show one: its mission's overview, opened on
 * it (the experiment's configuration selected, the launch lit); and, of an analysis launch, the training launches it
 * analysed and the results page of each. */

import { Group, Text } from "@mantine/core";

import type { Model } from "../../../api/models";
import { AnchorLink } from "../../../ui/links";
import { useMissionStatus } from "../../launches/status";
import { useMissionName } from "../../missions/missionName";
import { overviewLink } from "./overviewAddress";
import { launchPage } from "../../home/pages";

/** "In mission <name>: its configuration ↗" (`experiment` given: that experiment's; else the launch lit; `analysis`
 * given, an analysis mission file: scored by what it recorded). */
export function InMission({ launch, experiment, analysis }: { launch: string; experiment?: string; analysis?: string }) {
  const status = useMissionStatus(launch);
  const file = status.data ? status.data.mission.file_now ?? status.data.mission.launched_file ?? null : null;
  const name = useMissionName(file);
  if (!file) return null;
  const at = { ...(experiment ? { experiment: `${launch}/${experiment}` } : { launch }), ...(analysis ? { analysis } : {}) };
  return (
    <Text size="sm" c="dimmed">
      in mission{" "}
      <AnchorLink {...overviewLink(file, at)} size="sm" ff="monospace" aria-label={`The overview of mission ${name ?? file}`}>
        {name ?? file}
      </AnchorLink>
      {experiment ? ": its configuration on the overview ↗" : analysis ? ": this launch on the overview, scored by this analysis ↗"
        : ": this launch on the overview ↗"}
    </Text>
  );
}

/** Of an analysis launch: each training launch it analysed (its page), and the results page of its analyses there. */
export function AnalysedFrom({ launch }: { launch: Model<"Mission"> }) {
  const file = launch.launched_file;
  const sources = launch.source_missions ?? [];
  if (!sources.length || !file) return null;
  return (
    <Group gap={6} wrap="wrap">
      <Text size="sm" c="dimmed">analyses the checkpoints of</Text>
      {sources.map((source) => (
        <Text key={source} size="sm" c="dimmed" span>
          <AnchorLink {...launchPage(source)} size="sm" ff="monospace">{source}</AnchorLink>
          {" · "}
          <AnchorLink to="/launches/$launch/analysis/results" params={{ launch: source }} search={{ file: "", launches: [launch.mission] }} size="sm"
            aria-label={`The results of these analyses of ${source}`}>
            the results ↗
          </AnchorLink>
        </Text>
      ))}
    </Group>
  );
}
