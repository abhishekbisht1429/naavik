/** What varies among the sides, and who agrees: each component the sides do not agree on (the session's own
 * entries as "session settings"), with the sides in groups that have the same thing, a line each; one only some
 * have says which. One picked colours the sides on the picture by its groups and selects it in the drawing. */

import type { SidesRead } from "../overview/sidesCompared";
import { Swatch } from "../overview/SidesVerdict";

/** What the session's own entries are called, as the drawing calls their ring. */
export const SESSION_SETTINGS = "session settings";

export function WhatVaries({ read, picked, onPick, same }: {
  read: SidesRead;
  /** The one picked, by its place among the answer's `components` (null: none). */
  picked: number | null; onPick: (entry: number | null) => void;
  /** How many components are the same on every side (null: not known). */
  same: number | null;
}) {
  const { answer, labels, colours } = read;
  const count = answer.sides.length;
  const named = (sides: readonly number[]) => sides.map((side, at) => (
    <span key={side} className="mo-mono">{at > 0 ? " · " : ""}<Swatch colour={colours[side]!} />{labels[side]}</span>
  ));
  return (
    <div className="cc-varies" aria-label="What varies, and who agrees">
      {answer.components.length === 0 && <span className="mo-dim">the sides agree on every component</span>}
      <ul>
        {answer.components.map((entry, index) => {
          const name = entry.component ?? SESSION_SETTINGS;
          const kinds = entry.groups.length;
          return (
            <li key={name}>
              <button type="button" className="cc-varies-pick" aria-pressed={picked === index} title="Colour the sides by it, and select it below"
                onClick={() => onPick(picked === index ? null : index)}>
                <span className="mo-mono">{name}</span>
                {kinds > 1 && <span className="mo-dim">{kinds} kinds</span>}
                {entry.facts.length > 0 && <span className="mo-dim">{read.settings(entry.facts)}</span>}
              </button>
              <ul aria-label={`Who agrees on ${name}`}>
                {entry.groups.map((group) => <li key={group.join()}>{named(group)}{kinds === 1 && entry.lacking.length > 0 ? <span className="mo-dim"> only</span> : null}</li>)}
                {kinds > 1 && entry.lacking.length > 0 && <li><span className="mo-dim">without it: </span>{named(entry.lacking)}</li>}
              </ul>
            </li>
          );
        })}
      </ul>
      {same !== null && same > 0 && <div className="mo-dim">{same} the same in all {count}</div>}
    </div>
  );
}
