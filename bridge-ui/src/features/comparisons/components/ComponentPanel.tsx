/** The component selected in the drawing of two sides' components: what it is, which sides have it, each setting
 * the two are apart on with each one's value and what sets it (as the verdict's "what differs" writes them), the
 * rest in a line, and its arrows in words: what it needs, reads from, wraps and brings along, and what does so of
 * it; each of those selects that component. */

import { Fragment } from "react";

import { plural } from "../../missions/describe";
import type { SidesRead } from "../overview/sidesCompared";
import { Swatch, WhatDiffers } from "../overview/SidesVerdict";
import { ARROW_SAYS, type Compared, joinedTo, kindSays, type Pair, type PairNode } from "./compared";

/** `read` with only the settings `facts` and the sides `sides`: what "what differs" is written from. */
function narrowed(read: SidesRead, facts: readonly number[], sides: readonly number[]): SidesRead {
  const { answer } = read;
  return {
    ...read, labels: sides.map((side) => read.labels[side]!), colours: sides.map((side) => read.colours[side]!),
    answer: {
      ...answer,
      differences: answer.differences.filter((item) => facts.includes(item.fact)).map((item) => ({ ...item, values: sides.map((side) => item.values[side] ?? []) })),
    },
  };
}

const and = (names: readonly string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export function ComponentPanel({ read, compared, pair, found, onSelect, onClose }: {
  read: SidesRead; compared: Compared; pair: Pair; found: PairNode;
  onSelect: (id: string) => void; onClose: () => void;
}) {
  const { labels, colours, answer } = read;
  const { node, where, same, apart } = found;
  const shown = [...new Set(pair)];
  const named = (side: number) => <b className="mo-mono"><Swatch colour={colours[side]!} />{labels[side]}</b>;
  const two = shown.map((side) => labels[side]!);
  // Its settings that differ among the sides, but not between the two shown.
  const elsewhere = node.facts.filter((fact) => !apart.includes(fact));
  const lacking = answer.sides.map((_, side) => side).filter((side) => !node.sides.includes(side));
  const joined = joinedTo(compared, node.id, pair);
  const ways = [...new Map(joined.map((each) => [`${each.relation}:${each.out}`, each])).values()];

  return (
    <div className="cc-selected" aria-label={`Component ${node.label}`}>
      <div className="mo-panel-head" style={{ marginBottom: 0 }}>
        <span className="mo-title" style={{ textTransform: "none", letterSpacing: 0, fontSize: 14 }}>{node.label}</span>
        <button type="button" className="mo-link" onClick={onClose}>close</button>
      </div>
      <div className="mo-dim">{kindSays(node.kind)}{node.component ? <> · <span className="mo-mono">{node.component}</span></> : null}</div>
      <div aria-label="Which sides have it">
        {where === "both"
          ? <>in {shown.map((side, at) => <Fragment key={side}>{at > 0 ? " and in " : ""}{named(side)}</Fragment>)}</>
          : <>only in {named(where)}, not in {shown.filter((side) => side !== where).map((side) => <Fragment key={side}>{named(side)}</Fragment>)}</>}
        {answer.sides.length > 2 && (
          <div className="mo-dim">
            of all {answer.sides.length} sides: in {and(node.sides.map((side) => labels[side]!))}
            {lacking.length ? `; not in ${and(lacking.map((side) => labels[side]!))}` : ""}
          </div>
        )}
      </div>
      {where === "both" && apart.length > 0 && <WhatDiffers read={narrowed(read, apart, shown)} />}
      {where === "both" && (
        <div className="mo-dim" aria-label="What is the same">
          {apart.length > 0 ? `Its other settings are the same in ${and(two)}.`
            : same ? `Every setting of it is the same in ${and(two)}.`
              : `${and(two)} do not agree on it; the settings that differ are not named.`}
          {elsewhere.length > 0 && ` ${read.settings(elsewhere)} differ${elsewhere.length === 1 ? "s" : ""} on another side.`}
        </div>
      )}
      {ways.length > 0 && (
        <div className="cc-joined" aria-label="What it is joined to">
          {ways.map((way) => {
            const said = ARROW_SAYS[way.relation][way.out ? "out" : "in"];
            return (
              <div key={said} aria-label={said}>
                <span className="mo-dim">{said}: </span>
                {joined.filter((each) => each.relation === way.relation && each.out === way.out).map((each, at) => (
                  <Fragment key={each.other.id}>
                    {at > 0 ? ", " : ""}
                    <button type="button" className="mo-link mo-mono" title="Select it" onClick={() => onSelect(each.other.id)}>{each.other.label}</button>
                    {each.asked.length > 0 && <span className="mo-dim"> ({plural(each.asked.length, "key")}: {each.asked.join(", ")})</span>}
                    {where === "both" && each.sides.length < shown.length && <span className="mo-dim"> (only in {labels[each.sides[0]!]})</span>}
                  </Fragment>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
