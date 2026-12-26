/** A side read against the baseline, beside the ring: how the two are related and what sets them apart, then the
 * reading the bridge chose for them, in the words `naavik compare --side` says it in: two configurations' verdict
 * (or that of each side's best), the matched pairs one by one, or why there is no verdict; with what else may
 * explain it. Under it, the settings that differ among the sides: each side's values and the file that sets each.
 * A pair clicked selects its configuration on the ring. Its parts (the heading, a line that selects a
 * configuration, the cautions, what differs) are what the other layouts' panels are made of too. */

import type { ReactNode } from "react";

import type { Model } from "../../../api/models";
import { apartSays, matchedSays, reasonSays, relatedSays } from "../sidesSay";
import { cautionsSay, valueText } from "./overview";
import { FoldButton } from "./PanelFold";
import { pairSays, type SidesRead } from "./sidesCompared";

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

/** A panel's heading where a side is read against the baseline: its title and what it is of, the control that
 * folds the panels beside the ring, then which is read against which and how the two are related. */
export function ReadAgainst({ read, title, note, onFold }: { read: SidesRead; title: string; note: string; onFold?: () => void }) {
  const { answer, labels, colours, focus } = read;
  const base = answer.baseline;
  const against = answer.against[focus];
  const [side, baseline] = [labels[focus]!, labels[base]!];
  const apart = against ? apartSays(against, read.settings) : null;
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
        <div className="mo-dim" style={{ fontSize: 12.5 }} aria-label="How they are related">
          {relatedSays(against.related, side, baseline, read.nodeSays)}.{apart ? ` ${apart}` : ""}
        </div>
      )}
    </>
  );
}

/** A pair, or a cell, on a line that selects it on the ring: its name, its scores (or what sets it apart), and
 * what is said of it; `ahead`: its name in the best's gold. One the ring does not draw selects nothing. */
export function CellLine({ read, cell, name, scores, said, ahead = false, picked, onSelect }: {
  read: SidesRead; cell: number; name: string; scores: string; said: ReactNode; ahead?: boolean;
  /** It is one of several of which one is picked (said to a reader who cannot see it): whether it is the one. */
  picked?: boolean;
  onSelect: (configuration: number) => void;
}) {
  const dot = read.dotOf(cell);
  return (
    <button type="button" className="mo-pair" data-ahead={ahead || undefined} disabled={dot === undefined} aria-pressed={picked}
      title={dot === undefined ? "Not drawn on the ring" : "Select it on the ring"} onClick={() => dot !== undefined && onSelect(dot)}>
      <span className="mo-mono" style={{ fontWeight: 700 }}>{name}</span>
      {scores && <span className="mo-mono mo-dim">{scores}</span>}
      <span>{said}</span>
    </button>
  );
}

/** The settings that differ among the sides: each side's values of each, and the file that sets each value. */
export function WhatDiffers({ read }: { read: SidesRead }) {
  const { answer, labels, colours } = read;
  const differing = answer.differences.filter((item) => item.kind !== "same");
  return (
    <div aria-label="What differs">
      <div className="mo-title" style={{ marginBottom: 4 }}>What differs</div>
      {differing.length === 0 ? (
        <span className="mo-dim" style={{ fontSize: 12.5 }}>no setting differs among them</span>
      ) : differing.map((item) => (
        <div key={item.fact} className="mo-differs">
          <div>
            <span className="mo-mono">{answer.facts[item.fact]?.address}</span>
            {item.kind === "inside" && <span className="mo-dim"> · varies inside a side</span>}
          </div>
          <div className="mo-rows" style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }}>
            {item.values.map((values, index) => (
              <div key={index} style={{ display: "contents" }}>
                <span><Swatch colour={colours[index]!} />{labels[index]}</span>
                <span className="mo-mono">
                  {values.length === 0 ? <span className="mo-dim">(no configuration)</span> : values.map((value, at) => (
                    <span key={at}>
                      {at > 0 ? "; " : ""}{valueText(value.value, value.present)}
                      {value.node ? <span className="mo-dim"> [{value.origin?.kind ? `${value.origin.kind}: ` : ""}{value.node.replace(/^file:/, "")}]</span> : null}
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function SidesVerdict({ read, onSelect, onFold }: {
  read: SidesRead; onSelect: (configuration: number) => void;
  /** Folds the panels beside the ring (this one and the selected configuration under it) to the ring's side. */
  onFold?: () => void;
}) {
  const { answer, labels, focus, format, cellName } = read;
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

  let reading: ReactNode;
  if (against.reason) {
    reading = <div className="mo-verdict" aria-label="Why there is no verdict">{reasonSays(against.reason)}</div>;
  } else if (matched) {
    const left = matched.unmatched.flat().map(cellName);
    reading = (
      <>
        <div className="mo-verdict" aria-label="How the pairs went">{matchedSays(matched, side, baseline, read.settings, format)}</div>
        <div className="mo-pairs" aria-label="The pairs">
          {matched.pairs.map((pair, index) => {
            const [a, b] = [pair[0]!, pair[1]!];
            const one = answer.cells[a]?.configuration === answer.cells[b]?.configuration;
            const judged = matched.verdicts[index]!;
            return line(`${a}-${b}`, b, one ? cellName(b) : `${cellName(a)} | ${cellName(b)}`, `${mean(a)} → ${mean(b)}`, pairSays(read, a, b, judged),
              judged.verdict === "better" && judged.better !== null && judged.better !== undefined && mine.has(judged.better));
          })}
        </div>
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
            `${labels[index]}${cellName(cell) === labels[index] ? "" : ` ${cellName(cell)}`}`, "", `${read.scoreSays(cell)}${best ? " · its best" : ""}`))}
        </div>
        <div className="mo-verdict" aria-label="The verdict between them">
          {best ? "The best of each: " : ""}{pairSays(read, from, to, verdict)}
        </div>
        <Cautions of={[verdict]} />
      </>
    );
  } else {
    reading = <div className="mo-verdict">no verdict between them</div>;
  }

  return (
    <section className="mo-panel" aria-label="The verdict of the sides" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <ReadAgainst read={read} title="Verdict" note={answer.outcome ? answer.outcome.tag : "nothing to score by"} onFold={onFold} />
      {reading}
      <WhatDiffers read={read} />
    </section>
  );
}
