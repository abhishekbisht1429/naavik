/** The overview's header: the mission file, its launches and experiments in
 * short (how many done, failed, running; configurations; whether the code
 * and the mission file changed), and the pickers for the whole page: which
 * launches (all, or those of tags) and the outcome (a metric, how it is
 * read, which way is better). Launches whose runs are not here are fetched
 * from it. */

import { Checkbox, Popover, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { FetchMetrics } from "../../comparisons/FetchMetrics";
import { useTags } from "../../home/tags";
import { type Overview, type OverviewAsked, READINGS, readingText, stateCounts } from "./overview";

export interface HeaderProps {
  overview: Overview;
  file: string;
  asked: OverviewAsked;
  onAsk: (asked: OverviewAsked) => void;
  /** Every launch of the mission (the launches picker's choices), whatever is picked. */
  allLaunches: readonly string[];
  launchNumbers: ReadonlyMap<string, number>;
}

export function OverviewHeader({ overview, file, asked, onAsk, allLaunches, launchNumbers }: HeaderProps) {
  const counts = stateCounts(overview.experiments);
  const states = [
    ["finished", "done"], ["failed", "failed"], ["running", "running"], ["stopped", "stopped"], ["queued", "queued"],
  ].flatMap(([state, word]) => (counts.get(state!) ? [`${counts.get(state!)} ${word}`] : []));
  const unknown = counts.get(null) ?? 0;
  const changed = overview.launches.filter((launch) => launch.commit_changed).map((launch) => `#${launchNumbers.get(launch.launch)}`);
  const versions = [...new Set(overview.launches.flatMap((launch) => (launch.mission_file_version ? [launch.mission_file_version] : [])))];
  const notHere = overview.launches.filter((launch) => !launch.here);
  return (
    <header style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
      <div style={{ minWidth: 0 }}>
        <div className="mo-file">{file}</div>
        <div className="mo-dim" style={{ fontSize: 12.5 }} aria-label="The mission in short">
          {overview.launches.length} launch{overview.launches.length === 1 ? "" : "es"} · {overview.experiments.length} experiments
          {states.length || unknown ? ` (${[...states, ...(unknown ? [`${unknown} state not known`] : [])].join(", ")})` : ""}
          {" · "}{overview.configurations.filter((configuration) => configuration.experiments.length).length} configurations
          {" · "}{changed.length ? `code changed at ${changed.join(", ")}` : "the same code throughout"}
          {versions.length > 1 ? ` · mission file in ${versions.length} versions` : ""}
        </div>
        {notHere.length > 0 && <FetchAll launches={notHere.map((launch) => launch.launch)} launchNumbers={launchNumbers} />}
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <LaunchesPicker asked={asked} onAsk={onAsk} allLaunches={allLaunches} />
        <OutcomePicker overview={overview} asked={asked} onAsk={onAsk} />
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
          {launches.map((launch) => (
            <FetchMetrics key={launch} mission={launch} label={`Fetch #${launchNumbers.get(launch)} (${launch})`} />
          ))}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** Which launches: all, or those a tag is on (or on an experiment of). */
function LaunchesPicker({ asked, onAsk, allLaunches }: Pick<HeaderProps, "asked" | "onAsk" | "allLaunches">) {
  const tags = useTags();
  const [opened, setOpened] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const ofTag = useMemo(() => {
    const mine = new Set(allLaunches);
    return tags.flatMap((tag) => {
      const launches = [...new Set(tag.members.flatMap((member) => {
        const [kind, rest = ""] = [member.slice(0, member.indexOf(":")), member.slice(member.indexOf(":") + 1)];
        const launch = kind === "launch" ? rest : kind === "experiment" ? rest.split("/")[0]! : null;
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
    <Popover opened={opened} onChange={setOpened} position="bottom-end" withinPortal>
      <Popover.Target>
        <button type="button" className="mo-picker" data-open={opened || undefined} onClick={() => setOpened((open) => !open)}
          aria-label="Launches shown">
          Launches <b>{shown}</b>{picked.length ? <> · <b>{picked.join(", ")}</b></> : null} ▾
        </button>
      </Popover.Target>
      <Popover.Dropdown>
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

/** The outcome: a metric of those the runs write, how a run is read, which way is better. */
function OutcomePicker({ overview, asked, onAsk }: Pick<HeaderProps, "overview" | "asked" | "onAsk">) {
  const [opened, setOpened] = useState(false);
  const outcome = overview.outcome;
  if (!outcome) {
    return <span className="mo-picker" aria-label="Outcome">Outcome <b>none</b>: no run read here writes a metric</span>;
  }
  const better = outcome.higher_is_better ? "higher is better" : "lower is better";
  const ask = (change: Partial<OverviewAsked>) => onAsk({
    ...asked, metric: outcome.tag, higherIsBetter: outcome.higher_is_better, reading: outcome.reading, ...change,
  });
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" withinPortal width={340}>
      <Popover.Target>
        <button type="button" className="mo-picker" data-open={opened || undefined} onClick={() => setOpened((open) => !open)}
          aria-label="Outcome">
          Outcome <b>{outcome.tag} · {readingText(outcome.reading)} · {better}</b> ▾
        </button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm" aria-label="The outcome">
          <Select label="Metric" searchable data={overview.tags} value={outcome.tag} allowDeselect={false} comboboxProps={{ withinPortal: false }}
            onChange={(tag) => tag && ask({ metric: tag, higherIsBetter: !/loss|err|perplexity/i.test(tag) })} />
          <div>
            <Text size="sm" fw={500}>A run is read by</Text>
            <SegmentedControl fullWidth size="xs" value={outcome.reading} data={READINGS.map((item) => ({ ...item }))}
              onChange={(reading) => ask({ reading })} />
          </div>
          <div>
            <Text size="sm" fw={500}>Better</Text>
            <SegmentedControl fullWidth size="xs" value={outcome.higher_is_better ? "higher" : "lower"}
              data={[{ value: "higher", label: "higher" }, { value: "lower", label: "lower" }]}
              onChange={(value) => ask({ higherIsBetter: value === "higher" })} />
          </div>
          <Text size="xs" c="dimmed">The whole page follows it: each configuration's score and colour, every arrowhead, the best and the path. Nothing moves.</Text>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
