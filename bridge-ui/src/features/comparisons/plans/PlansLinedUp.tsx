/** Mission files against mission files, over the ring: the two plans as written, side by side and lined up by
 * name (`/comparisons/plans`, asked as the sides are): the baseline's and that of the side in focus, a row for
 * each job, recipe, setting and key either says. A row the two say differently is marked and says how (a different
 * value; of a list, the values more and fewer; "only here" beside the one that says it); with more than two
 * sides it also says who agrees among all of them. What is the same is dim, and a branch that is all the same is
 * folded: a branch clicked opens or folds. Each side's plan says what it was read from (the file as written now,
 * or as a launch ran it); a side with no plan is named with why. Under the trees, folded: how the text of the two
 * differs (`/comparisons/text-difference`, asked when it is opened). */

import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, useMemo, useState } from "react";

import { UnifiedDiff } from "../../../ui/UnifiedDiff";

import { useDomainPost } from "../../../api/hooks";
import { launchPage } from "../../home/pages";
import { plural } from "../../missions/describe";
import { LaunchNumber } from "../overview/LaunchNumber";
import { launchNumbers, shortText, valueText } from "../overview/overview";
import type { LayoutProps } from "../overview/sidesLayouts";
import { Swatch } from "../overview/SidesVerdict";
import { sidesQuery } from "../sides";
import {
  agree, agreeSays, differsSays, foldedSays, itemsMore, itemsOf, linedUp, type PlanRow, type PlansCompared, rowsShown, sourceOf,
} from "./plans";
import "./plans.css";

const NO_NUMBERS: ReadonlyMap<string, number> = new Map();

/** What a side's plan was read from, in words: the file as written now (a link to its page), or the file as a
 * launch ran it (the launch by its number where the ring knows it, else by its id). */
function Source({ read, numbers }: { read: string | null | undefined; numbers: ReadonlyMap<string, number> }) {
  const source = sourceOf(read);
  if (!source) return null;
  if ("file" in source) {
    return <><Link className="mo-named mo-mono" to="/missions/$" params={{ _splat: source.file }} title={source.file}>{shortText(source.file, 44)}</Link> as written now</>;
  }
  const number = numbers.get(source.launch);
  return (
    <>
      as launch{" "}
      {number === undefined
        ? <Link className="mo-named mo-mono" {...launchPage(source.launch)} title={`Open the launch's page: ${source.launch}`}>{shortText(source.launch, 28)}</Link>
        : <LaunchNumber launch={source.launch} number={number} />}
      {" "}ran it
    </>
  );
}

/** One side's cell of a row: what its plan says there (nothing: it does not say it), "only here" where the other
 * shown does not. Of two lists that differ, the values the other lacks are marked. */
function Cell({ row, side, shown, depth }: { row: PlanRow; side: 0 | 1; shown: readonly [number, number]; depth: number }) {
  const other = side === 0 ? 1 : 0;
  const mine = row.line?.values[shown[side]];
  const theirs = row.line?.values[shown[other]];
  const more = mine?.present && theirs?.present ? itemsMore(mine.value, theirs.value) : [];
  return (
    <span role="gridcell" className="pl-cell" style={{ paddingLeft: depth * 16 }}>
      {/* One neither of the two says (another side does) is named once, with no value. */}
      {(row.says[side] || (side === 0 && !row.says[other])) && (
        <>
          <span className="pl-twist" aria-hidden />
          <span className="pl-said">
            {row.word && <span className="pl-word">{row.word} </span>}
            <span className={row.word ? "pl-name" : "pl-key"}>{row.name}</span>
            {mine?.present && (
              <span className="pl-value">
                {" "}
                {itemsOf(mine.value).map((item, at) => (
                  <span key={at} data-more={more.includes(item) || undefined}>{at ? " " : ""}{valueText(item)}</span>
                ))}
              </span>
            )}
            {row.says[side] && !row.says[other] && <span className="pl-only"> only here</span>}
          </span>
        </>
      )}
    </span>
  );
}

/** A row of the two trees: the baseline's cell, the focus's, then how the two differ and (among several sides)
 * who agrees. A branch is opened and folded by a click or a key. */
function Row({ row, depth, open, shown, labels, several, onToggle }: {
  row: PlanRow; depth: number; open: boolean; shown: readonly [number, number]; labels: readonly string[]; several: boolean; onToggle: () => void;
}) {
  const branch = row.children.length > 0;
  const { line } = row;
  const [base, side] = [line?.values[shown[0]], line?.values[shown[1]]];
  const alike = line ? agree(line, ...shown) : true;
  const neither = !row.says[0] && !row.says[1];
  const how = [
    neither ? "neither of the two says it" : "",
    branch && !open ? foldedSays(row)
      : !line || neither ? ""
        : !alike ? (base?.present && side?.present ? differsSays(base.value, side.value) : "")
          : line.groups.length > 1 ? "the same in these two" : "",
  ].filter(Boolean).join(" · ");
  const keyed = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onToggle();
  };
  return (
    <div role="row" className="pl-row" aria-level={depth + 1} aria-label={row.word ? `${row.word} ${row.name}` : row.name}
      aria-expanded={branch ? open : undefined} tabIndex={branch ? 0 : undefined} title={branch ? (open ? "Fold it" : "Open it") : undefined}
      data-differs={row.differing ? "here" : row.elsewhere ? "elsewhere" : undefined}
      onClick={branch ? onToggle : undefined} onKeyDown={branch ? keyed : undefined}>
      <Cell row={row} side={0} shown={shown} depth={depth} />
      <Cell row={row} side={1} shown={shown} depth={depth} />
      <span role="gridcell" className="pl-how">
        {how && <span aria-label="How they differ">{how}</span>}
        {several && line && line.groups.length > 1 && (
          <span className="pl-agree" aria-label="Who agrees" title="The sides that say the same, group by group">{agreeSays(line, labels)}</span>
        )}
      </span>
    </div>
  );
}

/** The two plans as trees, lined up. */
function Trees({ plans, shown, labels, colours, numbers }: {
  plans: PlansCompared; shown: readonly [number, number]; labels: readonly string[]; colours: readonly string[]; numbers: ReadonlyMap<string, number>;
}) {
  const rows = useMemo(() => linedUp(plans.lines, shown[0], shown[1]), [plans.lines, shown[0], shown[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const several = plans.sides.length > 2;
  return (
    <div role="treegrid" className="pl-grid" aria-label="The two plans, line by line">
      <div role="row" className="pl-row pl-head">
        {shown.map((side, at) => (
          <span key={side} role="columnheader" className="pl-cell" aria-label={at ? "The plan of the side shown" : "The baseline's plan"}>
            <span className="pl-side"><Swatch colour={colours[side]!} />{labels[side]}</span>
            {at === 0 && <span className="mo-dim"> (baseline)</span>}
            <span className="mo-dim"> · <Source read={plans.read_from[side]} numbers={numbers} /></span>
          </span>
        ))}
        <span role="columnheader" className="pl-how mo-dim">{several ? "how they differ · who agrees" : "how they differ"}</span>
      </div>
      {rowsShown(rows, opened).map(({ row, depth, open }) => (
        <Row key={row.key} row={row} depth={depth} open={open} shown={shown} labels={labels} several={several}
          onToggle={() => setOpened((before) => new Map(before).set(row.key, !open))} />
      ))}
    </div>
  );
}

/** Folded under the trees: how the text `right` was read from differs from that of `left` (each as the plans'
 * `read_from` names it), as a unified difference; asked of the bridge when it is opened. */
export function TextFold({ left, right, names }: { left: string; right: string; names: readonly [string, string] }) {
  const [open, setOpen] = useState(false);
  const asked = useDomainPost("/api/v1/comparisons/text-difference", open ? { left, right } : null);
  // The answer for these two (not one kept while the next is read).
  const text = asked.data && asked.data.left === left && asked.data.right === right ? asked.data : null;
  return (
    <div className="mo-fold" aria-label="The text of the two">
      <button type="button" className="mo-fold-line" aria-expanded={open} onClick={() => setOpen((now) => !now)}
        title={`How the text of ${names[1]}'s mission file differs from that of ${names[0]}'s, line by line`}>
        <span><span aria-hidden>{open ? "▾" : "▸"}</span> Text</span>
        <span className="mo-link">{open ? "hide the text's difference" : "show how the two texts differ"}</span>
      </button>
      {open && !text && !asked.error && <div className="mo-dim pl-quiet">reading the two texts…</div>}
      {open && !text && asked.error && <div className="mo-dim pl-quiet" role="alert">The texts cannot be read: {asked.error.message}</div>}
      {open && text && (
        text.same ? <div className="mo-dim pl-quiet">the same text</div>
          : text.difference ? <UnifiedDiff text={text.difference} label={`How the text of ${names[1]} differs from that of ${names[0]}`} />
            : <div className="mo-dim pl-quiet">The two texts cannot be compared{text.problems.length ? `: ${text.problems.join("; ")}` : ""}</div>
      )}
    </div>
  );
}

/** How much differs, in a line: between the two shown, and what more among the other sides. */
function countSays(plans: PlansCompared, shown: readonly [number, number], labels: readonly string[]): string {
  const differing = plans.lines.filter((line) => !agree(line, ...shown)).length;
  const elsewhere = plans.lines.filter((line) => line.groups.length > 1 && agree(line, ...shown)).length;
  const [base, side] = [labels[shown[0]], labels[shown[1]]];
  const here = differing ? `${differing} of ${plural(plans.lines.length, "line")} differ between ${side} and ${base}`
    : `${side} and ${base} say the same in ${plans.lines.length === 1 ? "their one line" : `all ${plans.lines.length} lines`}`;
  return elsewhere ? `${here} · ${elsewhere} more among the other sides` : here;
}

export function PlansLinedUp({ read, overview, asked }: LayoutProps) {
  const { answer, labels, colours, focus, picked } = read;
  // Asked as the sides were: the same sides, baseline and score.
  const plans = useDomainPost("/api/v1/comparisons/plans", sidesQuery(picked, asked.baseline, overview?.outcome));
  const numbers = useMemo(() => (overview ? launchNumbers(overview) : NO_NUMBERS), [overview]);
  // The answer for the sides read now (not one kept while the next is read).
  const found = plans.data && plans.data.baseline === answer.baseline && plans.data.sides.length === answer.sides.length
    && plans.data.sides.every((name, index) => name === answer.sides[index]!.name) ? plans.data : null;
  const shown: readonly [number, number] = [answer.baseline, focus];
  const has = (side: number) => Boolean(found?.read_from[side]);
  // Why a side has no plan, as the bridge says it.
  const lacks = (side: number) => found?.no_plan[side] ?? "no plan to compare";
  const both = found !== null && focus !== answer.baseline && has(shown[0]) && has(shown[1]);
  const without = found ? found.sides.map((_, side) => side).filter((side) => !has(side)) : [];
  const others = found ? found.sides.map((_, side) => side).filter((side) => !shown.includes(side)) : [];
  const named = (side: number) => <span className="pl-side"><Swatch colour={colours[side]!} />{labels[side]}</span>;

  return (
    <section className="mo-panel pl-plans" aria-label="The plans lined up">
      <div className="mo-panel-head">
        <span className="mo-title">Plans</span>
        <span className="mo-note" style={{ flex: 1 }} aria-label="How much differs">{both ? countSays(found, shown, labels) : ""}</span>
      </div>
      {!found && !plans.error && <div className="mo-dim pl-quiet">reading the plans…</div>}
      {!found && plans.error && <div className="mo-dim pl-quiet" role="alert">The plans cannot be read: {plans.error.message}</div>}
      {found && !both && (
        <div className="mo-dim pl-quiet" aria-label="No two plans to line up">
          There are not two plans to line up{without.length ? " · " : "."}
          {without.map((side, at) => <span key={side}>{at ? "; " : ""}{labels[side]}: {lacks(side)}</span>)}
        </div>
      )}
      {found && both && (
        <>
          <Trees key={shown.join(":")} plans={found} shown={shown} labels={labels} colours={colours} numbers={numbers} />
          {others.length > 0 && (
            <div className="pl-others" aria-label="The other sides' plans">
              <span className="mo-dim">also compared:</span>
              {others.map((side) => (
                <span key={side}>
                  {named(side)}{" "}
                  <span className="mo-dim">
                    {has(side) ? <Source read={found.read_from[side]} numbers={numbers} /> : lacks(side)}
                  </span>
                </span>
              ))}
            </div>
          )}
          <TextFold left={found.read_from[shown[0]]!} right={found.read_from[shown[1]]!} names={[labels[shown[0]]!, labels[shown[1]]!]} />
        </>
      )}
    </section>
  );
}
