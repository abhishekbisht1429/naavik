/** The tray of what is picked for comparison, shown on a page while it is picking or anything is picked: each pick a
 * chip that takes it out (the first the baseline, as the Comparisons page reads its first side), "Compare N" opening
 * the Comparisons page on them (two or more), Clear, and (while the page is picking) Done. One tray for every page:
 * what is picked on Home and on a mission's page is in it (`usePicks`). A bar of its own in the page's flow, so it
 * is never over a drawing. */

import { Link } from "@tanstack/react-router";

import { plural } from "../../missions/describe";
import { comparisonOf, type SideAsked } from "../search";
import "./picking.css";
import { usePicks } from "./usePicks";

/** Why one pick alone is not compared. */
export const ONE_MORE = "pick one more: two or more are compared";

/** What a pick is, by the pointer: its target, or how many it has. */
function whatSays(pick: SideAsked): string {
  if (pick.targets.length === 1) return pick.targets[0]!;
  return plural(pick.targets.length, pick.targets.every((target) => target.startsWith("experiment:")) ? "experiment" : "target");
}

export function PickTray({ picking, hint, said = null, onDone }: {
  /** The page is picking: a click on what it draws picks it. */
  picking: boolean;
  /** What a click picks there, said while nothing is picked ("click a configuration to pick it"). */
  hint: string;
  /** What the page says of the last click, when it picked nothing (why not); null: nothing. */
  said?: string | null;
  /** Leaves picking (Done: the picks stay; compared: they are cleared). */
  onDone: () => void;
}) {
  const { picks, remove, clear } = usePicks();
  if (!picking && picks.length === 0) return null;
  return (
    <div className="pick-tray" role="region" aria-label="Picked to compare">
      <span className="pick-title">Compare</span>
      {picks.length === 0 ? <span className="pick-hint">{hint}</span> : (
        <ul className="pick-list" aria-label="Picked">
          {picks.map((pick, index) => (
            <li key={pick.name} className="pick-chip" aria-label={`Picked ${pick.name}`} title={whatSays(pick)} data-baseline={index === 0 || undefined}>
              <span className="pick-name">{pick.name}</span>
              {index === 0 && <span className="pick-role">baseline</span>}
              <button type="button" className="pick-remove" aria-label={`Remove ${pick.name}`} onClick={() => remove(pick.name)}>×</button>
            </li>
          ))}
        </ul>
      )}
      {said !== null ? <span className="pick-hint" role="status">{said}</span>
        : picks.length === 1 && <span className="pick-hint">{ONE_MORE}</span>}
      <span className="pick-spring" />
      {picks.length >= 2 ? (
        // Compared: the tray is emptied for the next comparison, and the page picks no more.
        <Link className="pick-go" {...comparisonOf(picks, picks[0]!.name)} onClick={() => { clear(); onDone(); }}>Compare {picks.length}</Link>
      ) : picks.length === 1 ? (
        <button type="button" className="pick-go" disabled title={ONE_MORE}>Compare 1</button>
      ) : null}
      {picks.length > 0 && <button type="button" onClick={clear}>Clear</button>}
      {picking && <button type="button" onClick={onDone}>Done</button>}
    </div>
  );
}
