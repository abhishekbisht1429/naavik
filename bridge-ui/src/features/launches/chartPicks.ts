/** What a chart of the results page holds in each slot (across, up, deep, colour): a coordinate or a measure,
 * as the core takes them (`ChartPick`). Which picks make a chart, and of what form, the core says
 * (`/presentation/chart-check`); here only how picks are placed, moved and swapped, how the figure is told
 * which slot holds what, and what a chart is called. */

import type { ChartPick } from "../../api/analysis";
import type { ChartCheck } from "../../api/presentation";
import { type ChartSlotName, type ChartSlots, PLACE_ALONG_TRAINING } from "../../ui/figures";

export const SLOT_NAMES: readonly ChartSlotName[] = ["x", "y", "z", "colour"];
/** What each slot is called where it is picked. */
export const SLOT_LABELS: Record<ChartSlotName, string> = { x: "Across (x)", y: "Up (y)", z: "Deep (z)", colour: "Colour" };
/** The positional slots, in order. */
const POSITIONAL: readonly ChartSlotName[] = ["x", "y", "z"];

export type ChartPicks = Partial<Record<ChartSlotName, ChartPick>>;

/** What tells two picks apart: a coordinate's name; a quantity with its entry and its change (its value of each
 * analysis is not: the same measure of another value is still that measure). */
export function pickKey(pick: ChartPick): string {
  if (pick.coordinate) return `coordinate:${pick.coordinate}`;
  const { quantity, entry, change, distance } = pick.measure!;
  return `measure:${quantity}\u0000${entry ?? ""}\u0000${change ?? ""}\u0000${change ? distance ?? "l2" : ""}`;
}

/** `pick` put in `slot` in place of what is there; held in another slot, it moves (as the core's offers are of). */
export function placedIn(picks: ChartPicks, slot: ChartSlotName, pick: ChartPick): ChartPicks {
  const key = pickKey(pick);
  const kept = Object.entries(picks).filter(([other, each]) => other !== slot && pickKey(each) !== key);
  return { ...Object.fromEntries(kept), [slot]: pick };
}

export function removedFrom(picks: ChartPicks, slot: ChartSlotName): ChartPicks {
  return Object.fromEntries(Object.entries(picks).filter(([other]) => other !== slot));
}

/** What `a` and `b` hold, swapped (either may be empty). */
export function swapped(picks: ChartPicks, a: ChartSlotName, b: ChartSlotName): ChartPicks {
  const { [a]: first, [b]: second, ...rest } = picks;
  return { ...rest, ...(second && { [a]: second }), ...(first && { [b]: first }) };
}

/** The slots as the figure takes them: a measure by its place among the chart's measures, which the core lists in
 * slot order (`ChartCheck.measures`). */
export function figureSlots(picks: ChartPicks): ChartSlots {
  let measures = 0;
  const slots: ChartSlots = {};
  for (const slot of SLOT_NAMES) {
    const pick = picks[slot];
    if (pick) slots[slot] = pick.coordinate ? { coordinate: pick.coordinate } : { measure: measures++ };
  }
  return slots;
}

/** A quantity through training: its value up; with entry axes, each run's entries as a grid (the first axis up,
 * the quantity in colour). */
export function throughTraining(quantity: { name: string; axes: readonly string[] }, field: string | null = null): ChartPicks {
  const measure = { measure: { quantity: quantity.name, field } };
  const place = { coordinate: PLACE_ALONG_TRAINING };
  return quantity.axes[0] ? { x: place, y: { coordinate: quantity.axes[0] }, colour: measure } : { x: place, y: measure };
}

/** What a coordinate is called in a chart's title. */
function coordinateText(name: string): string {
  return name === PLACE_ALONG_TRAINING ? "training" : name;
}

/** What a chart is called: its measures (as the core names them, once it has checked them; till then their
 * quantities) and what they are over (through training, over settings or entries), or against each other, or
 * their spread. */
export function chartTitle(picks: ChartPicks, check?: ChartCheck): string {
  const ordered = SLOT_NAMES.flatMap((slot) => (picks[slot]?.measure ? [picks[slot]!.measure!] : []));
  const named = check && check.measures.length === ordered.length ? check.measures.map((each) => each.name)
    : ordered.map((each) => (each.entry ? `${each.quantity}/${each.entry}` : each.quantity));
  const over = POSITIONAL.flatMap((slot) => (picks[slot]?.coordinate ? [picks[slot]!.coordinate!] : []));
  if (named.length === 0) return over.map(coordinateText).join(" and ") || "nothing picked";
  if (over.length === 0) {
    return named.length === 1 ? `${named[0]} · spread over the analyses` : `${named[1]} against ${named[0]}${named[2] ? ` and ${named[2]}` : ""}`;
  }
  const where = over.length === 1 && over[0] === PLACE_ALONG_TRAINING ? "through training" : `over ${over.map(coordinateText).join(" and ")}`;
  return `${named.join(" and ")} · ${where}`;
}

/** The values a chart of one measure through training is of, as `/presentation/analysis/values` takes them (its
 * numbers, a row per run): a quantity (or one entry) without a change; null for any other chart. */
export function valuesOf(check: ChartCheck): { quantity: string; field: string | null; entry: string | null } | null {
  const [measure] = check.measures;
  if (check.form !== "lines" || check.measures.length !== 1 || check.keep.length !== 1 || check.keep[0] !== PLACE_ALONG_TRAINING) return null;
  if (!measure || measure.change !== null) return null;
  return { quantity: measure.quantity, field: measure.field, entry: measure.entry };
}
