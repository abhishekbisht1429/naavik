/** The overview's header: the mission file, its launches and experiments in
 * short (how many done, failed, running; configurations; whether the code
 * and the mission file changed), and the pickers for the whole page: which
 * launches (all, or those of tags) and the outcome (a metric, how it is
 * read, which way is better). Launches whose runs are not here are fetched
 * from it. */

import { Checkbox, Popover, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { FetchLaunch } from "./FetchLaunch";
import { OutcomePicker } from "./OutcomePicker";
import { runStateColour, runStateCounts, runStateText } from "./runStates";
import { LaunchNumbers } from "./LaunchNumber";
import { launchOfNode } from "../../home/pages";
import { useTags } from "../../home/tags";
import { launchReads } from "./analyses";
import { analysisMissionNames } from "./analysisNames";
import { fileShort, launchFiles, type Overview, type OverviewAsked } from "./overview";
import { plural } from "../../missions/describe";
import { useRemembered } from "../../../ui/kept";
import { WITHIN_WINDOW } from "../../../ui/theme";

export interface HeaderProps {
  overview: Overview;
  /** The mission file it is of; null: of experiments picked (of any files: its launches' files are named). */
  file: string | null;
  /** What its choices are remembered by (its overview's). */
  keptBy: string;
  asked: OverviewAsked;
  onAsk: (asked: OverviewAsked) => void;
  /** Every launch of the mission (the launches picker's choices), whatever is picked. */
  allLaunches: readonly string[];
  launchNumbers: ReadonlyMap<string, number>;
}

export function OverviewHeader({ overview, file, keptBy, asked, onAsk, allLaunches, launchNumbers }: HeaderProps) {
  const missionNames = analysisMissionNames(overview);
  const counts = new Map(runStateCounts(overview.experiments).map(({ state, count }) => [state, count]));
  // Each state's count in its colour, done first.
  const states = (["finished", "failed", "running", "stopped", "queued"] as const).flatMap((state) => (counts.get(state)
    ? [<span key={state} style={{ color: runStateColour(state) }}>{counts.get(state)} {runStateText(state)}</span>] : []));
  const unknown = overview.experiments.length - [...counts.values()].reduce((sum, count) => sum + count, 0);
  const changed = overview.launches.filter((launch) => launch.commit_changed).map((launch) => launch.launch);
  const versions = [...new Set(overview.launches.flatMap((launch) => (launch.mission_file_version ? [launch.mission_file_version] : [])))];
  const notHere = overview.launches.filter((launch) => !launch.here);
  return (
    <header className="mo-header">
      <div style={{ minWidth: 0 }}>
        {/* A mission's own page names its file above; of picked experiments, the files of their launches. */}
        {file === null && <div className="mo-file">{launchFiles(overview).join(" · ") || "what is compared"}</div>}
        <div className="mo-dim" style={{ fontSize: 12.5 }} aria-label="The mission in short">
          {overview.kind === "analysis" ? `analysis mission · ${readsInShort(overview, launchNumbers)}` : `${plural(overview.launches.length, "launch", "launches")}`}
          {" · "}{overview.experiments.length} experiments
          {states.length || unknown ? <> ({[...states, ...(unknown ? [<span key="unknown">{unknown} state not known</span>] : [])]
            .flatMap((said, at) => (at ? [", ", said] : [said]))})</> : ""}
          {" · "}{overview.configurations.filter((configuration) => configuration.experiments.length).length} {overview.kind === "analysis" ? "analysis " : ""}configurations
          {" · "}{changed.length ? <>code changed at <LaunchNumbers launches={changed} numbers={launchNumbers} /></> : "the same code throughout"}
          {versions.length > 1 ? ` · mission file in ${versions.length} versions` : ""}
          {overview.training_read && ` · ${trainingReadText(overview, overview.training_read)}`}
          {overview.analyses.length > 0 && ` · analysed by ${overview.analyses.map((mission) => `${missionNames.get(mission.file) ?? "an analysis mission"} (${plural(mission.launches.length, "launch", "launches")})`).join(", ")}`}
        </div>
        {notHere.length > 0 && <FetchAll launches={notHere.map((launch) => launch.launch)} launchNumbers={launchNumbers} />}
      </div>
      {/* Each picker in a place of its own, of one width whatever it says: neither moves as the other's words change. */}
      <div className="mo-pickers">
        <LaunchesPicker keptBy={keptBy} asked={asked} onAsk={onAsk} allLaunches={allLaunches} />
        <OutcomePicker overview={overview} asked={asked} onAsk={onAsk} launchNumbers={launchNumbers} />
      </div>
    </header>
  );
}

function FetchAll({ launches, launchNumbers }: { launches: string[]; launchNumbers: ReadonlyMap<string, number> }) {
  return (
    <Popover position="bottom-start" withinPortal>
      <Popover.Target>
        <button type="button" className="mo-button" style={{ marginTop: 6 }}>
          Fetch {launches.length === 1 ? "the launch" : `all ${launches.length} launches`} not here
        </button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs" aria-label="Launches not here">
          <Text size="sm">These ran elsewhere: their runs are read from copies fetched here (metrics only).</Text>
          {launches.map((launch) => <FetchLaunch key={launch} launch={launch} number={launchNumbers.get(launch)} />)}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

const NO_TAGS: string[] = [];

/** Which launches: all, or those a tag is on (or on an experiment of). */
function LaunchesPicker({ keptBy, asked, onAsk, allLaunches }: Pick<HeaderProps, "keptBy" | "asked" | "onAsk" | "allLaunches">) {
  const tags = useTags();
  const [opened, setOpened] = useState(false);
  // The tags picked, remembered with the launches they come to (`asked`'s): all launches asked, none is picked.
  const [pickedTags, setPicked] = useRemembered<string[]>(`missionOverview:launchTags:${keptBy}`, []);
  const picked = asked.launches?.length ? pickedTags : NO_TAGS;
  const ofTag = useMemo(() => {
    const mine = new Set(allLaunches);
    return tags.flatMap((tag) => {
      const launches = [...new Set(tag.members.flatMap((member) => {
        const launch = launchOfNode(member);
        return launch && mine.has(launch) ? [launch] : [];
      }))];
      return launches.length ? [{ name: tag.name, colour: tag.colour, launches }] : [];
    });
  }, [tags, allLaunches]);
  const pick = (names: string[]) => {
    setPicked(names);
    const launches = [...new Set(ofTag.filter((tag) => names.includes(tag.name)).flatMap((tag) => tag.launches))];
    onAsk({ ...asked, launches: names.length ? launches : undefined });
  };
  const shown = asked.launches?.length ? `${asked.launches.length} of ${allLaunches.length}` : `all ${allLaunches.length}`;
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" withinPortal middlewares={WITHIN_WINDOW}>
      <Popover.Target>
        <button type="button" className="mo-picker" data-open={opened || undefined} onClick={() => setOpened((open) => !open)}
          aria-label="Launches shown" title={`Launches ${shown}${picked.length ? ` · ${picked.join(", ")}` : ""}`}>
          <span className="mo-picker-said">Launches <b>{shown}</b>{picked.length ? <> · <b>{picked.join(", ")}</b></> : null}</span> ▾
        </button>
      </Popover.Target>
      <Popover.Dropdown className="mo-scrolls">
        <Stack gap="xs" aria-label="Launches by tag">
          <Checkbox label={`All ${allLaunches.length} launches`} checked={!picked.length} onChange={() => pick([])} />
          {ofTag.length === 0 && <Text size="xs" c="dimmed">No tag is on these launches or their experiments.</Text>}
          {ofTag.map((tag) => (
            <Checkbox key={tag.name} checked={picked.includes(tag.name)}
              label={<span><span style={{ color: tag.colour }}>●</span> {tag.name} <Text span size="xs" c="dimmed">({tag.launches.length})</Text></span>}
              onChange={(event) => pick(event.currentTarget.checked ? [...picked, tag.name] : picked.filter((name) => name !== tag.name))} />
          ))}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** An analysis mission's launches in short: `2 launches (#1 reads batch.yaml #1, #2 reads batch.yaml #2)`. */
function readsInShort(overview: Overview, launchNumbers: ReadonlyMap<string, number>): string {
  const reads = launchReads(overview);
  const count = `${plural(overview.launches.length, "launch", "launches")}`;
  const said = overview.launches.flatMap((launch) => (reads.has(launch.launch) ? [`#${launchNumbers.get(launch.launch) ?? "?"} reads ${reads.get(launch.launch)}`] : []));
  return said.length ? `${count} (${said.join(", ")})` : count;
}

/** How many of the training's configurations an analysis mission read: `6 of batch.yaml's 9 configurations read`. */
function trainingReadText(overview: Overview, [read, of]: readonly [number, number]): string {
  const files = [...new Set(overview.trained.flatMap((item) => (item.file ? [fileShort(item.file)] : [])))];
  return `${read} of ${files.length === 1 ? `${files[0]}'s` : "the training's"} ${plural(of, "configuration")} read`;
}
