/** Where a part sits in its whole (a run and the launch, tag or file it belongs to), beside the ring, which lights
 * the part: the whole's configurations as bars by score with the part marked among them, its place in a line, the
 * configurations of the rest it differs from least with their verdicts, and, of a session file, what the part
 * changed from the file as written: the file's value and its own, with the file that sets each. A bar or a line
 * clicked selects its configuration on the ring. */

import { plural } from "../../missions/describe";
import { withinSays } from "../sidesSay";
import { changedFromFile, placeSays, type SetValue, sitsBars } from "../whereItSits";
import { scoreColour, valueText } from "./overview";
import type { LayoutProps } from "./sidesLayouts";
import { pairSays } from "./sidesCompared";
import { Cautions, CellLine, ReadAgainst } from "./SidesVerdict";

/** A value with what set it, as "what differs" writes one. */
function SetBy({ value }: { value: SetValue }) {
  return (
    <span className="mo-mono">
      {valueText(value.value, value.present)}
      {value.file ? <span className="mo-dim"> [{value.kind ? `${value.kind}: ` : ""}{value.file}]</span> : null}
    </span>
  );
}

export function WhereItSits({ read, overview, onSelect, onFold }: LayoutProps) {
  const { answer, labels, focus, format, cellName } = read;
  const within = answer.against[focus]?.within;
  if (!within) return null;
  // The part is the side in focus, or (the side holds the baseline) the baseline; the whole is the other.
  const partSide = answer.sides.findIndex((side) => side.cells.includes(within.part));
  const whole = labels[partSide === focus ? answer.baseline : focus]!;
  const bars = sitsBars(answer, within);
  const scores = bars.flatMap((bar) => bar.score?.mean ?? []);
  const higher = answer.outcome?.higher_is_better !== false;
  const [worst, best] = higher ? [Math.min(...scores), Math.max(...scores)] : [Math.max(...scores), Math.min(...scores)];
  // A configuration the part's runs are of too (others' runs of it): told apart from the part.
  const name = (cell: number) => `${cellName(cell)}${cell !== within.part && answer.cells[cell]?.configuration === answer.cells[within.part]?.configuration ? " (other runs)" : ""}`;
  const changed = changedFromFile(answer, within, overview);
  const unjudged = bars.some((bar) => !bar.part && bar.stands === null && bar.score !== null);

  return (
    <section className="mo-panel" aria-label="Where it sits" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <ReadAgainst read={read} title="Where it sits" onFold={onFold}
        note={`${cellName(within.part)} and the ${plural(within.rest.length, "other")} of ${whole}${answer.outcome ? ` · ${answer.outcome.tag}` : ""}`} />
      <div className="mo-verdict" aria-label="Its place" title={withinSays(within, cellName(within.part))}>{placeSays(within)}</div>
      <div className="mo-sits" role="list" aria-label="The configurations of the whole, by score">
        {bars.map((bar) => {
          const dot = read.dotOf(bar.cell);
          return (
            <div key={bar.cell} role="listitem">
              <button type="button" className="mo-sits-row" data-part={bar.part || undefined} disabled={dot === undefined}
                title={dot === undefined ? "Not drawn on the ring" : "Select it on the ring"} onClick={() => dot !== undefined && onSelect(dot)}>
                <span className="mo-mono" style={{ fontWeight: 700 }}>{name(bar.cell)}</span>
                <span className="mo-sits-track" aria-hidden>
                  {bar.along !== null && (
                    <span style={{ width: `${Math.max(3, bar.along * 100)}%`, background: scoreColour(bar.score!.mean, worst, best) }} />
                  )}
                </span>
                <span className="mo-mono">{bar.score ? format(bar.score.mean) : "no score"}</span>
                <span className={bar.part ? undefined : "mo-dim"}>{bar.part ? "◀ this one" : bar.stands ?? ""}</span>
              </button>
            </div>
          );
        })}
      </div>
      {unjudged && (
        <div className="mo-dim" style={{ fontSize: 11.5 }}>
          Clearly ahead or behind is said of the nearest configurations, which the verdicts below are of; the place counts them all.
        </div>
      )}
      {within.nearest.length > 0 && (
        <div>
          <div className="mo-title" style={{ marginBottom: 4 }}>The nearest of the rest</div>
          <div className="mo-pairs" aria-label="The nearest of the rest">
            {within.nearest.map((near) => (
              <CellLine key={near.cell} read={read} cell={near.cell} name={name(near.cell)} onSelect={onSelect}
                scores={near.facts.length ? `${read.settings(near.facts)} apart` : "the same settings"} said={pairSays(read, within.part, near.cell, near.verdict)} />
            ))}
          </div>
        </div>
      )}
      <Cautions of={within.nearest.map((near) => near.verdict)} />
      {changed && (
        <div aria-label="What it changed from the file">
          <div className="mo-title" style={{ marginBottom: 4 }}>What it changed from the file</div>
          {changed.length === 0 ? (
            <span className="mo-dim" style={{ fontSize: 12.5 }}>nothing: it ran the file as written</span>
          ) : changed.map((item) => (
            <div key={item.fact} className="mo-differs">
              <div className="mo-mono">{item.address}</div>
              <div className="mo-rows" style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }}>
                <span className="mo-dim">the file</span>
                {item.written ? <SetBy value={item.written} /> : <span className="mo-dim">not read here</span>}
                <span className="mo-dim">this one</span>
                <span>
                  {item.ran.length === 0 ? <span className="mo-dim">not said</span>
                    : item.ran.map((value, at) => <span key={at}>{at > 0 ? "; " : ""}<SetBy value={value} /></span>)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** What the ring lights where a part is shown in its whole: the part's configuration, the rest faint. */
export function sitsLit(read: LayoutProps["read"]): ReadonlySet<number> | null {
  const within = read.answer.against[read.focus]?.within;
  const dot = within ? read.dotOf(within.part) : undefined;
  return dot === undefined ? null : new Set([dot]);
}
