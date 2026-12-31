/** What the runs are scored by, chosen: a mission's overview has it in its header, a launch's tree of runs over the
 * tree. Of a training, a metric its runs write or what analyses of its checkpoints recorded; of an analysis, what its
 * analyses recorded. */

import { Button, Popover, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { type ComponentPropsWithoutRef, forwardRef, type KeyboardEvent, useState } from "react";

import { plural } from "../../missions/describe";
import { keepsEscape, takesEscape } from "../../../ui/keepsEscape";
import { WITHIN_WINDOW } from "../../../ui/theme";
import { analysisOutcomeText, askingEntry, readsText } from "./analyses";
import { analysisMissionNames, entryName, entryShort, entryTitle } from "./analysisNames";
import { FetchLaunch } from "./FetchLaunch";
import { askedSettings, type Overview, type OverviewAsked, READINGS, readingText } from "./overview";
import { TagChooser } from "./TagChooser";
import "./overview.css";

export interface OutcomePickerProps {
  overview: Overview;
  asked: OverviewAsked;
  onAsk: (asked: OverviewAsked) => void;
  launchNumbers: ReadonlyMap<string, number>;
  /** It stands on a page of the app, not on the overview's dark ground: its button is the app's own. */
  onPage?: boolean;
  /** What changes with it, said under the choices (left out: the overview's). */
  follows?: string;
}

export function OutcomePicker(props: OutcomePickerProps) {
  return props.overview.kind === "analysis" ? <RecordedOutcome {...props} /> : <TrainingOutcome {...props} />;
}

/** The button that opens the choices: what is chosen now. */
const OutcomeButton = forwardRef<HTMLButtonElement, { shown: string; opened: boolean; onPage?: boolean } & ComponentPropsWithoutRef<"button">>(
  function OutcomeButton({ shown, opened, onPage = false, ...given }, ref) {
    // Escape on it closes the choices, and nothing they are open over.
    const button = { ...given, ...takesEscape(opened), onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== "Escape" || !opened) return;
      event.preventDefault();
      event.currentTarget.click();
    } };
    const said = <><span className="mo-picker-said">Outcome <b>{shown}</b></span> {opened ? "▴" : "▾"}</>;
    return onPage
      ? <Button ref={ref} {...button} size="compact-xs" variant="default" tt="none" fw={400} aria-label="Outcome" title={`Outcome ${shown}`}><span>{said}</span></Button>
      : <button ref={ref} {...button} type="button" className="mo-picker" data-open={opened || undefined} aria-label="Outcome" title={`Outcome ${shown}`}>{said}</button>;
  });

/** Nothing to choose from, and why. */
function NoOutcome({ why, onPage = false }: { why: string; onPage?: boolean }) {
  return onPage
    ? <Text size="xs" c="dimmed" aria-label="Outcome">Outcome none: {why}</Text>
    : <span className="mo-picker" aria-label="Outcome" title={`${why[0]!.toUpperCase()}${why.slice(1)}`}><span className="mo-picker-said">Outcome <b>none</b>: {why}</span></span>;
}

/** The outcome: a metric of those the runs write (read as `last`, `best` or the mean of its last points), or a
 * quantity the analyses of the launches' checkpoints recorded (an entry per analysis configuration: read as its
 * fields, at each configuration's latest checkpoint or its best); and which way is better. */
function TrainingOutcome({ overview, asked, onAsk, launchNumbers, onPage, follows }: OutcomePickerProps) {
  const missionNames = analysisMissionNames(overview);
  const [opened, setOpened] = useState(false);
  const outcome = overview.outcome;
  const analysis = overview.analysis;
  const entries = overview.analysis_entries;
  if (!outcome && !entries.length) {
    return <NoOutcome why="no run read here writes a metric" onPage={onPage} />;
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
        <OutcomeButton shown={shown} opened={opened} onPage={onPage} onClick={() => setOpened((open) => !open)} />
      </Popover.Target>
      <Popover.Dropdown className="mo-outcomes mo-scrolls" {...keepsEscape}>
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
          <Text size="xs" c="dimmed">{follows ?? "The whole page follows it: each configuration's score and colour, every arrowhead, the best and the path. Nothing moves."}</Text>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** An analysis mission's outcome: a quantity its analyses recorded, read as one of its fields (of one entry, or
 * their mean), at each configuration's latest checkpoint analysed or its best; and which way is better. */
function RecordedOutcome({ overview, asked, onAsk, onPage, follows }: OutcomePickerProps) {
  const [opened, setOpened] = useState(false);
  const outcome = overview.outcome;
  if (!outcome) {
    return <NoOutcome why="no analysis read here recorded anything" onPage={onPage} />;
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
        <OutcomeButton shown={shown} opened={opened} onPage={onPage} onClick={() => setOpened((open) => !open)} />
      </Popover.Target>
      <Popover.Dropdown className="mo-outcomes mo-scrolls" {...keepsEscape}>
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
          <Text size="xs" c="dimmed">{follows ?? "On the graph: one quantity at a time. Changing it recolours and relabels; nothing moves."}</Text>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
