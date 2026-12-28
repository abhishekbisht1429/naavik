/** The overview's header: the mission file, its launches and experiments in
 * short (how many done, failed, running; configurations; whether the code
 * and the mission file changed), and the pickers for the whole page: which
 * launches (all, or those of tags) and the outcome (a metric, how it is
 * read, which way is better). Launches whose runs are not here are fetched
 * from it. */

import { Checkbox, Popover, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { FetchMetrics } from "../FetchMetrics";
import { runStateColour, runStateCounts, runStateText } from "./runStates";
import { LaunchNumbers } from "./LaunchNumber";
import { launchOfNode, launchPage } from "../../home/pages";
import { TagChooser } from "./TagChooser";
import { useTags } from "../../home/tags";
import { analysisOutcomeText, askingEntry, launchReads, readsText } from "./analyses";
import { analysisMissionNames, entryName, entryShort, entryTitle } from "./analysisNames";
import { askedSettings, fileShort, launchFiles, type Overview, type OverviewAsked, READINGS, readingText } from "./overview";
import { plural } from "../../missions/describe";
import { useRemembered } from "../../../ui/kept";

/** A picker's dropdown is no higher than the window leaves it under its button (px kept clear of the edge): past that it
 * scrolls (`mo-scrolls`). */
const WITHIN_WINDOW = { size: { padding: 12 } };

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
        {overview.kind === "analysis"
          ? <RecordedPicker overview={overview} asked={asked} onAsk={onAsk} />
          : <OutcomePicker overview={overview} asked={asked} onAsk={onAsk} launchNumbers={launchNumbers} />}
      </div>
    </header>
  );
}

/** Fetch one launch's metrics, followed in place (the button becomes its progress): `Fetch #2`, its id beneath. */
function FetchLaunch({ launch, number }: { launch: string; number: number | undefined }) {
  return (
    <div className="mo-fetch">
      <FetchMetrics mission={launch} label={`Fetch #${number ?? "?"}`} inPlace size="xs" />
      <Link className="mo-dim mo-mono mo-named" {...launchPage(launch)} title={`Open its page: ${launch}`}>{launch}</Link>
    </div>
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

/** The outcome: a metric of those the runs write (read as `last`, `best` or the mean of its last points), or a
 * quantity the analyses of the launches' checkpoints recorded (an entry per analysis configuration: read as its
 * fields, at each configuration's latest checkpoint or its best); and which way is better. */
function OutcomePicker({ overview, asked, onAsk, launchNumbers }: Pick<HeaderProps, "overview" | "asked" | "onAsk" | "launchNumbers">) {
  const missionNames = analysisMissionNames(overview);
  const [opened, setOpened] = useState(false);
  const outcome = overview.outcome;
  const analysis = overview.analysis;
  const entries = overview.analysis_entries;
  if (!outcome && !entries.length) {
    return <span className="mo-picker" aria-label="Outcome" title="No run read here writes a metric"><span className="mo-picker-said">Outcome <b>none</b>: no run read here writes a metric</span></span>;
  }
  const ownAsk = (change: Partial<OverviewAsked>) => onAsk({
    ...asked, analysis: undefined, metric: outcome?.tag, higherIsBetter: outcome?.higher_is_better, reading: outcome?.reading, ...change,
  });
  const entryAsked = analysis ? entries[analysis.entry] : undefined;
  const analysisAsk = (change: Partial<NonNullable<OverviewAsked["analysis"]>>) => analysis && onAsk({
    ...asked,
    analysis: {
      file: analysis.file ?? null, quantity: analysis.quantity, settings: askedSettings(analysis.settings), part: analysis.part ?? null,
      field: analysis.field ?? null, checkpoint: analysis.checkpoint as "latest" | "best", higherIsBetter: analysis.higher_is_better, ...change,
    },
  });
  const shown = analysisOutcomeText(overview)
    ?? (outcome ? `${outcome.tag} · ${readingText(outcome.reading)} · ${outcome.higher_is_better ? "higher is better" : "lower is better"}` : "none");
  const tags = overview.tags;
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" withinPortal middlewares={WITHIN_WINDOW} width={entries.length ? 600 : 380}>
      <Popover.Target>
        <button type="button" className="mo-picker" data-open={opened || undefined} onClick={() => setOpened((open) => !open)}
          aria-label="Outcome" title={`Outcome ${shown}`}>
          <span className="mo-picker-said">Outcome <b>{shown}</b></span> {opened ? "▴" : "▾"}
        </button>
      </Popover.Target>
      <Popover.Dropdown className="mo-outcomes mo-scrolls">
        <Stack gap={10} aria-label="The outcome">
          {outcome && (
            <div role="group" aria-label="From its own sessions">
              <div className="mo-title">From its own sessions</div>
              <TagChooser tags={tags} chosen={!analysis ? outcome.tag : null} label="its own sessions' metrics"
                onChoose={(tag) => ownAsk({ metric: tag, higherIsBetter: !overview.lower_is_better.includes(tag) })} />
            </div>
          )}
          {overview.analyses.map((mission) => {
            const mine = entries.flatMap((entry, index) => (entry.file === mission.file ? [{ entry, index }] : []));
            const missing = mission.launches.filter((launch) => !mission.here.includes(launch));
            return (
              <div key={mission.file ?? ""} role="group" aria-label={`From analyses of its launches: ${missionNames.get(mission.file) ?? ""}`}>
                <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                  <span className="mo-title">From analyses of its launches</span>
                  <span className="mo-note" title={mission.file ?? undefined}>{missionNames.get(mission.file) ?? "an analysis mission"} ({readsText(mission, launchNumbers)}) · one entry per analysis configuration</span>
                </div>
                <div className="mo-entries">
                  {/* A row per quantity; a chip per configuration of the analysis it was recorded with. */}
                  {[...new Set(mine.map(({ entry }) => entry.quantity))].map((quantity) => (
                    <div key={quantity} className="mo-quantity">
                      <span className="mo-mono mo-quantity-name" title={quantity}>{quantity}</span>
                      <span className="mo-chips">
                        {mine.filter(({ entry }) => entry.quantity === quantity).map(({ entry, index }) => {
                          const on = analysis?.entry === index;
                          return (
                            <button key={index} type="button" className="mo-entry" aria-pressed={on}
                              aria-label={`${entry.quantity} · ${entryShort(overview, entry)}`} title={entryTitle(overview, entry)}
                              onClick={() => onAsk({ ...asked, analysis: askingEntry(entry, asked.analysis) })}>
                              {on ? "✓ " : ""}{entryName(overview, entry)}
                              <span className="mo-dim">
                                {" · "}{plural(entry.configurations, "configuration")}
                                {entry.entries.length ? ` · ${entry.entries.length} ${entry.kind === "family" ? "keys" : "entries"}` : ""}
                                {entry.combine ? ` · combine: ${entry.combine}` : " · no combine"}
                              </span>
                            </button>
                          );
                        })}
                      </span>
                    </div>
                  ))}
                  {mine.length === 0 && <span className="mo-dim" style={{ fontSize: 12 }}>{missing.length ? "its launches are not here: fetch them to read what they recorded" : "nothing recorded that reads here"}</span>}
                </div>
                {missing.length > 0 && (
                  <div className="mo-fetches">
                    {missing.map((launch) => <FetchLaunch key={launch} launch={launch} number={mission.numbers[mission.launches.indexOf(launch)] ?? undefined} />)}
                  </div>
                )}
              </div>
            );
          })}
          <div className="mo-outcome-how">
            {analysis && entryAsked ? (
              <>
                <div>
                  <Text size="xs" c="dimmed">Reading</Text>
                  {/* None picked: by the quantity's combine strategy (none of them marked when it has none). */}
                  <SegmentedControl size="xs" value={analysis.field ?? entryAsked.combine ?? ""} aria-label="Each analysis read as"
                    data={entryAsked.fields.map((field) => ({ value: field, label: field }))} onChange={(field) => analysisAsk({ field })} />
                </div>
                {entryAsked.entries.length > 0 && (
                  <Select size="xs" label="Entry" w={170} value={analysis.part ?? ""} allowDeselect={false} comboboxProps={{ withinPortal: false }}
                    data={[{ value: "", label: "their mean" }, ...entryAsked.entries.map((part) => ({ value: part, label: part }))]}
                    onChange={(part) => analysisAsk({ part: part || null })} />
                )}
                <div>
                  <Text size="xs" c="dimmed">Checkpoint</Text>
                  <SegmentedControl size="xs" value={analysis.checkpoint} aria-label="At each configuration's"
                    data={[{ value: "latest", label: "latest" }, { value: "best", label: "best" }]}
                    onChange={(checkpoint) => analysisAsk({ checkpoint: checkpoint as "latest" | "best" })} />
                </div>
                <div>
                  <Text size="xs" c="dimmed">Better</Text>
                  <SegmentedControl size="xs" value={analysis.higher_is_better ? "higher" : "lower"} aria-label="Better"
                    data={[{ value: "higher", label: "higher" }, { value: "lower", label: "lower" }]}
                    onChange={(value) => analysisAsk({ higherIsBetter: value === "higher" })} />
                </div>
              </>
            ) : outcome ? (
              <>
                <div>
                  <Text size="xs" c="dimmed">A run is read by</Text>
                  <SegmentedControl size="xs" value={outcome.reading} data={READINGS.map((item) => ({ ...item }))}
                    onChange={(reading) => ownAsk({ reading })} />
                </div>
                <div>
                  <Text size="xs" c="dimmed">Better</Text>
                  <SegmentedControl size="xs" value={outcome.higher_is_better ? "higher" : "lower"}
                    data={[{ value: "higher", label: "higher" }, { value: "lower", label: "lower" }]}
                    onChange={(value) => ownAsk({ higherIsBetter: value === "higher" })} />
                </div>
              </>
            ) : null}
          </div>
          <Text size="xs" c="dimmed">The whole page follows it: each configuration's score and colour, every arrowhead, the best and the path. Nothing moves.</Text>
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

/** An analysis mission's outcome: a quantity its analyses recorded, read as one of its fields (of one entry, or
 * their mean), at each configuration's latest checkpoint analysed or its best; and which way is better. */
function RecordedPicker({ overview, asked, onAsk }: Pick<HeaderProps, "overview" | "asked" | "onAsk">) {
  const [opened, setOpened] = useState(false);
  const outcome = overview.outcome;
  if (!outcome) {
    return <span className="mo-picker" aria-label="Outcome" title="No analysis read here recorded anything"><span className="mo-picker-said">Outcome <b>none</b>: no analysis read here recorded anything</span></span>;
  }
  const quantity = overview.quantities.find((each) => each.name === outcome.tag);
  const checkpoint = outcome.reading === "best" ? "best" : "latest";
  const field = overview.outcome_field ?? quantity?.combine ?? "no combine";
  const now = { quantity: outcome.tag, field: overview.outcome_field, part: overview.outcome_part, checkpoint, higherIsBetter: outcome.higher_is_better } as const;
  const ask = (change: Partial<NonNullable<OverviewAsked["recorded"]>>) => onAsk({ ...asked, recorded: { ...now, ...change } });
  const shown = [`${outcome.tag}${overview.outcome_part ? ` [${overview.outcome_part}]` : ""}`, field,
    outcome.higher_is_better ? "higher is better" : "lower is better", `at the ${checkpoint} checkpoint`].join(" · ");
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" withinPortal middlewares={WITHIN_WINDOW} width={520}>
      <Popover.Target>
        <button type="button" className="mo-picker" data-open={opened || undefined} onClick={() => setOpened((open) => !open)}
          aria-label="Outcome" title={`Outcome ${shown}`}>
          <span className="mo-picker-said">Outcome <b>{shown}</b></span> {opened ? "▴" : "▾"}
        </button>
      </Popover.Target>
      <Popover.Dropdown className="mo-outcomes mo-scrolls">
        <Stack gap={10} aria-label="The outcome">
          <div role="group" aria-label="What its analyses recorded">
            <div className="mo-title">What its analyses recorded</div>
            <div className="mo-entries">
              {overview.quantities.map((each) => (
                <button key={each.name} type="button" className="mo-entry" aria-pressed={each.name === outcome.tag} aria-label={each.name}
                  onClick={() => ask({ quantity: each.name, field: null, part: null, higherIsBetter: !overview.lower_is_better.includes(each.name) })}>
                  <span className="mo-mono">{each.name === outcome.tag ? "✓ " : "\u2002 "}{each.name}</span>
                  <span className="mo-dim">{each.kind}{each.entries.length ? ` · ${each.entries.length} ${each.kind === "family" ? "keys" : "entries"}` : ""}</span>
                  <span className="mo-dim">{each.combine ? `combine: ${each.combine}` : "no combine"}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="mo-outcome-how">
            {quantity && quantity.fields.length > 1 && (
              <div>
                <Text size="xs" c="dimmed">Reading</Text>
                <SegmentedControl size="xs" value={overview.outcome_field ?? quantity.combine ?? ""} aria-label="Each analysis read as"
                  data={quantity.fields.map((each) => ({ value: each, label: each }))} onChange={(each) => ask({ field: each })} />
              </div>
            )}
            {quantity && quantity.entries.length > 0 && (
              <Select size="xs" label="Entry" w={170} value={overview.outcome_part ?? ""} allowDeselect={false} comboboxProps={{ withinPortal: false }}
                data={[{ value: "", label: "their mean" }, ...quantity.entries.map((part) => ({ value: part, label: part }))]}
                onChange={(part) => ask({ part: part || null })} />
            )}
            <div>
              <Text size="xs" c="dimmed">Checkpoint</Text>
              <SegmentedControl size="xs" value={checkpoint} aria-label="At each configuration's"
                data={[{ value: "latest", label: "latest" }, { value: "best", label: "best" }]}
                onChange={(each) => ask({ checkpoint: each as "latest" | "best" })} />
            </div>
            <div>
              <Text size="xs" c="dimmed">Better</Text>
              <SegmentedControl size="xs" value={outcome.higher_is_better ? "higher" : "lower"} aria-label="Better"
                data={[{ value: "higher", label: "higher" }, { value: "lower", label: "lower" }]}
                onChange={(each) => ask({ higherIsBetter: each === "higher" })} />
            </div>
          </div>
          <Text size="xs" c="dimmed">On the graph: one quantity at a time. Changing it recolours and relabels; nothing moves.</Text>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
