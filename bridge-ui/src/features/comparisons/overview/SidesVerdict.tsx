/** A side read against the baseline, beside the ring: how the two are related and what sets them apart, then the
 * reading the bridge chose for them, in the words `naavik compare --side` says it in: two configurations' verdict
 * (or that of each side's best), the matched pairs one by one, or why there is no verdict; with what else may
 * explain it; and the two configurations a verdict is of, over training on one chart (of matched pairs: the pair
 * picked). The reading stands first in a few words (`readShort`), the sentences under it. Under it, the settings
 * that differ among the sides as a table: a setting a row, a side a column, each value in short; a row opened says
 * each side's values in full and the file that sets each.
 * A pair clicked selects its configuration on the ring. Its parts (the heading, a line that selects a
 * configuration, the cautions, what differs) are what the other layouts' panels are made of too. */

import { type ReactNode, useState } from "react";

import type { Model } from "../../../api/models";
import { plural } from "../../missions/describe";
import { apartSays, matchedSays, readingTone, readShort, reasonSays, relatedSays } from "../sidesSay";
import { cautionsSay, type Overview, runLabels, shortText, valueText } from "./overview";
import { FoldButton } from "./PanelFold";
import { namedAs, RunCurves } from "./RunCurves";
import { cellRuns, pairSays, type SidesRead } from "./sidesCompared";

export function Swatch({ colour }: { colour: string }) {
  return <span className="mo-side-swatch" style={{ background: colour }} />;
}

/** What else may explain verdicts, each caution once. */
export function Cautions({ of }: { of: readonly Pick<Model<"VerdictView">, "cautions">[] }) {
  const said = [...new Set(of.flatMap((verdict) => cautionsSay(verdict)))];
  if (!said.length) return null;
  return (
    <ul className="mo-dim" aria-label="What else may explain it" style={{ fontSize: 12, margin: 0, paddingLeft: 18 }}>
      {said.map((caution) => <li key={caution}>{caution}</li>)}
    </ul>
  );
}

/** How many settings the line under a panel's heading names of those that set the two apart: more are counted
 * (the panel lists them under it). */
const NAMED = 3;
/** How long a file the two share is written there: a longer path keeps its end. */
const SHARED_ROOM = 44;

/** A panel's heading where a side is read against the baseline: its title and what it is of, the control that
 * folds the panels beside the ring, then which is read against which and, on a line, how the two are related (the
 * whole of it on hover, where a path is cut short). */
export function ReadAgainst({ read, title, note, onFold }: { read: SidesRead; title: string; note: string; onFold?: () => void }) {
  const { answer, labels, colours, focus } = read;
  const base = answer.baseline;
  const against = answer.against[focus];
  const [side, baseline] = [labels[focus]!, labels[base]!];
  const apart = against ? apartSays(against, read.settings, NAMED) : null;
  const related = (named: (node: string) => string) => (against ? `${relatedSays(against.related, side, baseline, named)}.${apart ? ` ${apart}` : ""}` : "");
  const [short, whole] = [related((node) => shortText(read.nodeSays(node), SHARED_ROOM)), related(read.nodeSays)];
  return (
    <>
      <div className="mo-panel-head" style={{ marginBottom: 0 }}>
        <span className="mo-title">{title}</span>
        <span className="mo-note" style={{ flex: 1 }}>{note}</span>
        {onFold && <FoldButton onFold={onFold} />}
      </div>
      <div style={{ fontSize: 14, fontWeight: 700 }} aria-label="Which is read against which">
        <Swatch colour={colours[focus]!} />{side} <span className="mo-dim" style={{ fontWeight: 400 }}>against</span>{" "}
        <Swatch colour={colours[base]!} />{baseline} <span className="mo-dim" style={{ fontWeight: 400 }}>(baseline)</span>
      </div>
      {against && (
        <div className="mo-dim" style={{ fontSize: 12 }} aria-label="How they are related" title={short === whole ? undefined : whole}>{short}</div>
      )}
    </>
  );
}

/** A pair, or a cell, on a line that selects it on the ring: its name, its scores (or what sets it apart), and
 * what is said of it; `ahead`: its name in the best's gold. One the ring does not draw selects nothing. */
export function CellLine({ read, cell, name, scores, said, ahead = false, picked, onPick, onSelect }: {
  read: SidesRead; cell: number; name: string; scores: string; said: ReactNode; ahead?: boolean;
  /** It is one of several of which one is picked (said to a reader who cannot see it): whether it is the one. */
  picked?: boolean;
  /** Picks it among them, clicked (drawn on the ring or not). */
  onPick?: () => void;
  onSelect: (configuration: number) => void;
}) {
  const dot = read.dotOf(cell);
  const selects = dot === undefined ? "Not drawn on the ring" : "Select it on the ring";
  return (
    <button type="button" className="mo-pair" data-ahead={ahead || undefined} disabled={dot === undefined && !onPick} aria-pressed={picked}
      title={onPick ? `${selects} · ${picked ? "its curves are under the pairs" : "show the two over training"}` : selects}
      onClick={() => { if (dot !== undefined) onSelect(dot); onPick?.(); }}>
      <span className="mo-mono" style={{ fontWeight: 700 }}>{name}</span>
      {scores && <span className="mo-mono mo-dim">{scores}</span>}
      <span>{said}</span>
    </button>
  );
}

/** Two cells over training on one chart, as a configuration compared with another is drawn: their runs' curves of
 * what the sides are scored by, each cell's runs one group, called as the cell is called here (`names`). */
export function PairCurves({ read, overview, cells, names }: {
  read: SidesRead; overview: Overview | null; cells: readonly [number, number]; names: readonly [string, string];
}) {
  const { answer, tag } = read;
  const runs = cellRuns(answer, cells[0] === cells[1] ? [cells[0]] : cells);
  if (!tag || !runs.length) return null;
  const called = answer.cells.map((_, cell) => (cell === cells[0] ? names[0] : cell === cells[1] ? names[1] : read.cellName(cell)));
  const { label, configurationOf } = runLabels({ launches: overview?.launches ?? [] }, runs, called);
  return (
    <RunCurves tag={tag} runs={runs} label={`${tag} of both over training`} figureLabel={`${tag} of ${names[0]} and ${names[1]}`}
      named={(curves) => namedAs(curves, (sessions) => {
        const found = sessions.map(configurationOf).find((cell) => cell !== undefined);
        return found === undefined ? "?" : called[found]!;
      }, label)} />
  );
}

type SideValues = Model<"SideDifferenceView">["values"][number];

/** How many sides the table of what differs has a column for: with more, it has the two read against each other
 * (every side's values are in a row opened). */
const SIDE_COLUMNS = 3;
/** How long a value is written in the table. */
const VALUE_ROOM = 22;

/** A side's values of a setting in the table: each in short, a setting it does not have as a dash; all of them in
 * full on hover. */
function ValuesCell({ values }: { values: SideValues }) {
  if (values.length === 0) return <span className="mo-differ-value mo-dim" title="no configuration">–</span>;
  return (
    <span className="mo-mono mo-differ-value" data-none={values.every((value) => !value.present) || undefined}
      title={values.map((value) => valueText(value.value, value.present)).join("; ")}>
      {values.map((value) => (value.present ? shortText(valueText(value.value), VALUE_ROOM) : "–")).join(" · ")}
    </span>
  );
}

const sameValues = (one: SideValues, other: SideValues) =>
  JSON.stringify(one.map((value) => [value.present, value.value])) === JSON.stringify(other.map((value) => [value.present, value.value]));

/** The settings that differ among the sides, as a table: a setting a row, a side a column, each value in short. A
 * row opened says each side's values of it in full, and the file that sets each. With more sides than it has
 * columns for, the columns are those of `pair` (the baseline and the side read against it), and the settings those
 * two agree on stand last, faint. */
export function WhatDiffers({ read, pair }: { read: SidesRead; pair?: readonly [number, number] }) {
  const { answer, labels, colours } = read;
  const sides = labels.map((_, index) => index);
  const columns = pair && sides.length > SIDE_COLUMNS ? [...pair] : sides;
  const agreed = (item: (typeof answer.differences)[number]) => columns.length < sides.length
    && columns.every((side) => sameValues(item.values[side] ?? [], item.values[columns[0]!] ?? []));
  const differing = answer.differences.filter((item) => item.kind !== "same");
  const rows = [...differing.filter((item) => !agreed(item)), ...differing.filter(agreed)];
  const inside = differing.filter((item) => item.kind === "inside").length;
  const counts = [
    ...(differing.length > inside ? [`${differing.length - inside} between sides`] : []),
    ...(inside ? [`${inside} inside a side`] : []),
  ].join(" · ");
  return (
    <div aria-label="What differs">
      <div className="mo-panel-head" style={{ marginBottom: 4 }}>
        <span className="mo-title">What differs</span>
        {differing.length > 0 && <span className="mo-note" title={`${plural(differing.length, "setting")} differ among the sides`}>{counts}</span>}
      </div>
      {differing.length === 0 ? (
        <span className="mo-dim" style={{ fontSize: 12.5 }}>no setting differs among them</span>
      ) : (
        <div className="mo-differ-table" style={{ ["--mo-differ-sides" as string]: columns.length }}>
          <div className="mo-differ-row mo-differ-head">
            <span />
            <span className="mo-dim">setting</span>
            {columns.map((side) => <span key={side} className="mo-mono mo-differ-value"><Swatch colour={colours[side]!} />{labels[side]}</span>)}
          </div>
          {rows.map((item) => {
            const address = answer.facts[item.fact]?.address ?? "?";
            const at = address.indexOf(": ");
            return (
              <details key={item.fact} className="mo-differ" data-agreed={agreed(item) || undefined}>
                <summary className="mo-differ-row" title="Each side's value in full, and the file that sets it">
                  <span className="mo-differ-caret" aria-hidden>▸</span>
                  <span className="mo-mono">
                    {at > 0 ? <><span className="mo-dim">{address.slice(0, at + 2)}</span>{address.slice(at + 2)}</> : address}
                  </span>
                  {columns.map((side) => <ValuesCell key={side} values={item.values[side] ?? []} />)}
                </summary>
                <div className="mo-differs">
                  <div>
                    <span className="mo-mono">{address}</span>
                    {item.kind === "inside" && <span className="mo-dim"> · varies inside a side</span>}
                  </div>
                  <div className="mo-rows" style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }}>
                    {item.values.map((values, index) => (
                      <div key={index} style={{ display: "contents" }}>
                        <span><Swatch colour={colours[index]!} />{labels[index]}</span>
                        <span className="mo-mono">
                          {values.length === 0 ? <span className="mo-dim">(no configuration)</span> : values.map((value, place) => (
                            <span key={place}>
                              {place > 0 ? "; " : ""}{valueText(value.value, value.present)}
                              {value.node ? <span className="mo-dim"> [{value.origin?.kind ? `${value.origin.kind}: ` : ""}{value.node.replace(/^file:/, "")}]</span> : null}
                            </span>
                          ))}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SidesVerdict({ read, overview = null, curves = true, onSelect, onFold }: {
  read: SidesRead; onSelect: (configuration: number) => void;
  /** The ring's overview: how its launches are numbered, for the curves' lines. */
  overview?: Overview | null;
  /** Whether the two configurations of a verdict are drawn over training here (not where the layout draws them). */
  curves?: boolean;
  /** Folds the panels beside the ring (this one and the selected configuration under it) to the ring's side. */
  onFold?: () => void;
}) {
  const { answer, labels, focus, format, cellName } = read;
  // Of matched pairs, the one picked (by its two cells): its two over training are drawn under the pairs.
  const [picked, setPicked] = useState<string | null>(null);
  const base = answer.baseline;
  const against = answer.against[focus];
  if (!against) return null;
  const [side, baseline] = [labels[focus]!, labels[base]!];
  const { matched, verdict } = against;
  const cells = (index: number) => answer.sides[index]!;
  // The two cells a verdict between two configurations (or each side's best) speaks of.
  const cellOf = (index: number) => cells(index).best ?? (cells(index).cells.length === 1 ? cells(index).cells[0]! : null);
  const [from, to] = [cellOf(base), cellOf(focus)];

  const line = (key: string, cell: number, name: string, scores: string, said: string, ahead = false) => (
    <CellLine key={key} read={read} cell={cell} name={name} scores={scores} said={said} ahead={ahead} onSelect={onSelect} />
  );
  const mean = (cell: number) => {
    const score = answer.cells[cell]?.score;
    return score ? format(score.mean) : "–";
  };
  const mine = new Set(cells(focus).cells);
  // A cell called by its side, and by its own name where that says more.
  const sideCell = (index: number, cell: number) => `${labels[index]}${cellName(cell) === labels[index] ? "" : ` ${cellName(cell)}`}`;

  let reading: ReactNode;
  if (against.reason) {
    reading = <div className="mo-verdict" aria-label="Why there is no verdict">{reasonSays(against.reason)}</div>;
  } else if (matched) {
    const left = matched.unmatched.flat().map(cellName);
    const shown = matched.pairs.find((pair) => `${pair[0]}-${pair[1]}` === picked);
    reading = (
      <>
        <div className="mo-verdict" aria-label="How the pairs went">{matchedSays(matched, side, baseline, read.settings, format)}</div>
        <div className="mo-pairs" aria-label="The pairs">
          {matched.pairs.map((pair, index) => {
            const [a, b] = [pair[0]!, pair[1]!];
            const one = answer.cells[a]?.configuration === answer.cells[b]?.configuration;
            const judged = matched.verdicts[index]!;
            const key = `${a}-${b}`;
            return (
              <CellLine key={key} read={read} cell={b} name={one ? cellName(b) : `${cellName(a)} | ${cellName(b)}`} scores={`${mean(a)} → ${mean(b)}`}
                said={pairSays(read, a, b, judged)} onSelect={onSelect}
                ahead={judged.verdict === "better" && judged.better !== null && judged.better !== undefined && mine.has(judged.better)}
                picked={curves ? picked === key : undefined} onPick={curves ? () => setPicked(picked === key ? null : key) : undefined} />
            );
          })}
        </div>
        {curves && shown && (
          <PairCurves read={read} overview={overview} cells={[shown[0]!, shown[1]!]} names={[sideCell(base, shown[0]!), sideCell(focus, shown[1]!)]} />
        )}
        {left.length > 0 && <div className="mo-dim" style={{ fontSize: 12 }}>with no pair: {left.join(", ")}</div>}
        <Cautions of={matched.verdicts} />
      </>
    );
  } else if (verdict && from !== null && to !== null) {
    const best = against.reading === "best_of_each";
    reading = (
      <>
        <div className="mo-pairs" aria-label="Their scores">
          {[[base, from] as const, [focus, to] as const].map(([index, cell]) => line(String(cell), cell,
            sideCell(index, cell), "", `${read.scoreSays(cell)}${best ? " · its best" : ""}`))}
        </div>
        <div className="mo-verdict" aria-label="The verdict between them">
          {best ? "The best of each: " : ""}{pairSays(read, from, to, verdict)}
        </div>
        <Cautions of={[verdict]} />
        {curves && <PairCurves read={read} overview={overview} cells={[from, to]} names={[sideCell(base, from), sideCell(focus, to)]} />}
      </>
    );
  } else {
    reading = null;
  }

  return (
    <section className="mo-panel" aria-label="The verdict of the sides" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <ReadAgainst read={read} title="Verdict" note={answer.outcome ? answer.outcome.tag : "nothing to score by"} onFold={onFold} />
      <div className="mo-reading" data-tone={readingTone(against, cells(focus).cells) ?? undefined}>
        <div className="mo-reading-head" aria-label="The reading in short">{readShort(against, cells(focus).cells, format)}</div>
        {reading}
      </div>
      <WhatDiffers read={read} pair={[base, focus]} />
    </section>
  );
}
