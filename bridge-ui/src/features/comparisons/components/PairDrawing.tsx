/** Two sides' components, drawn as Home draws its graph (`ui/graphs`): a ring per component in the session
 * graph's colour for its kind; one both have in the open space, glowing with how many of its settings differ
 * where the two do not agree on it; one only a side has inside that side's ring; the session graph's arrows,
 * dashed where only one of the two has it. Under it, what the glow, the rings and the dashes mean, and the same
 * reading in words (a canvas says nothing to a screen reader): each name selects its component, whose panel opens
 * beside the drawing. */

import { useMemo, useState } from "react";

import { NetworkGraph } from "../../../ui/graphs";
import { plural } from "../../missions/describe";
import type { SidesRead } from "../overview/sidesCompared";
import { Swatch } from "../overview/SidesVerdict";
import { ComponentPanel } from "./ComponentPanel";
import { type Compared, type Pair, pairGraph, type PairNode } from "./compared";

import "./components.css";

/** The name the drawing's settings are kept under in this browser. */
const SETTINGS_NAME = "comparison-components";

export interface PairDrawingProps {
  /** The sides as the page reads them: their names, colours and the settings that differ. */
  read: SidesRead;
  /** Their components (`/comparisons/components`, asked for the same sides). */
  compared: Compared;
  /** The two sides drawn, by their places among the sides. */
  pair: Pair;
  /** The component selected (its node's id), when the page says it; none given: the drawing's own. */
  selected?: string | null;
  onSelected?: (id: string | null) => void;
  height?: number;
}

/** Some of the components, named on a line: each name selects its component. */
function Named({ title, found, swatch, says, selected, onSelect }: {
  title: string; found: readonly PairNode[]; swatch?: string; says?: (each: PairNode) => string;
  selected: string | null; onSelect: (id: string | null) => void;
}) {
  if (found.length === 0) return null;
  return (
    <div className="cc-words-row">
      <span className="mo-dim">{swatch ? <Swatch colour={swatch} /> : null}{title} ({found.length})</span>
      <span role="list" aria-label={title} className="cc-names">
        {found.map((each) => {
          const more = says?.(each) ?? "";
          const on = selected === each.node.id;
          return (
            <span key={each.node.id} role="listitem">
              <button type="button" className="cc-name mo-mono" aria-pressed={on} onClick={() => onSelect(on ? null : each.node.id)}>
                {each.node.label}{more ? <span className="mo-dim"> {more}</span> : null}
              </button>
            </span>
          );
        })}
      </span>
    </div>
  );
}

export function PairDrawing({ read, compared, pair, selected, onSelected, height = 420 }: PairDrawingProps) {
  const { labels, colours, answer } = read;
  const [a, b] = pair;
  const drawn = useMemo(() => pairGraph(compared, answer.differences, [a, b], labels, colours), [compared, answer.differences, a, b, labels, colours]);
  const [own, setOwn] = useState<string | null>(null);
  const chosen = selected === undefined ? own : selected;
  const choose = (id: string | null) => { setOwn(id); onSelected?.(id); };
  const all = [...drawn.found.values()];
  const title = `The components of ${labels[a]} and ${labels[b]}`;
  const names = { selected: chosen, onSelect: choose };

  return (
    <div className="cc-pair">
      <NetworkGraph graph={drawn.graph} style={drawn.style} label={title} settingsName={SETTINGS_NAME} height={height}
        spotlight={drawn.glows} selected={chosen} onSelected={choose}
        panel={(node, actions) => {
          const found = drawn.found.get(node.id);
          return found ? <ComponentPanel read={read} compared={compared} pair={pair} found={found} onSelect={actions.select} onClose={actions.close} /> : null;
        }} />
      <div className="cc-key mo-dim" aria-label="How to read the drawing">
        a glow: its settings differ, how many beside its name · no glow: the same in both · inside a ring: only that side has it ·
        a dashed arrow: only one has it
      </div>
      <div className="cc-words" aria-label={`${title}, in words`}>
        <Named title="settings differ" found={all.filter((each) => each.where === "both" && !each.same)} {...names}
          says={(each) => (each.apart.length ? plural(each.apart.length, "setting") : "")} />
        {[...new Set(pair)].map((side) => (
          <Named key={side} title={`only in ${labels[side]}`} swatch={colours[side]} found={all.filter((each) => each.where === side)} {...names} />
        ))}
        <Named title="the same in both" found={all.filter((each) => each.where === "both" && each.same)} {...names} />
      </div>
    </div>
  );
}
