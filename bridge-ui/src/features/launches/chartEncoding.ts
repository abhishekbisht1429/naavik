/** A chart's encoding: what it holds in each channel (x, y, z, color), a coordinate or a measure each, as the
 * core takes them (`ChartPick`). Which encodings make a chart, and of what form, the core says
 * (`/presentation/chart-check`); here only how fields are placed, moved and swapped, how the figure is told
 * which channel holds what, and what fields and charts are called. */

import type { AnalysisSetting, ChartMeasureAsked, ChartPick } from "../../api/analysis";
import type { ChartCheck } from "../../api/presentation";
import { type ChartSlotName, type ChartSlots, PLACE_ALONG_TRAINING } from "../../ui/figures";
import type { AxisKind } from "./experimentTree";
import { settingLabels } from "./resultsTable";

export const SLOT_NAMES: readonly ChartSlotName[] = ["x", "y", "z", "colour"];
/** What each channel is called. */
export const SLOT_LABELS: Record<ChartSlotName, string> = { x: "x", y: "y", z: "z", colour: "color" };
/** The positional slots, in order. */
const POSITIONAL: readonly ChartSlotName[] = ["x", "y", "z"];

export type ChartEncoding = Partial<Record<ChartSlotName, ChartPick>>;

/** What tells two encoding apart: a coordinate's name; a quantity with its entry and its change (its value of each
 * analysis is not: the same measure of another value is still that measure). */
export function fieldKey(pick: ChartPick): string {
  if (pick.coordinate) return `coordinate:${pick.coordinate}`;
  const { quantity, entry, change, distance } = pick.measure!;
  return `measure:${quantity}\u0000${entry ?? ""}\u0000${change ?? ""}\u0000${change ? distance ?? "l2" : ""}`;
}

/** `pick` put in `slot` in place of what is there; held in another slot, it moves (as the core's offers are of). */
export function placedIn(encoding: ChartEncoding, slot: ChartSlotName, pick: ChartPick): ChartEncoding {
  const key = fieldKey(pick);
  const kept = Object.entries(encoding).filter(([other, each]) => other !== slot && fieldKey(each) !== key);
  return { ...Object.fromEntries(kept), [slot]: pick };
}

export function removedFrom(encoding: ChartEncoding, slot: ChartSlotName): ChartEncoding {
  return Object.fromEntries(Object.entries(encoding).filter(([other]) => other !== slot));
}

/** What `a` and `b` hold, swapped (either may be empty). */
export function swapped(encoding: ChartEncoding, a: ChartSlotName, b: ChartSlotName): ChartEncoding {
  const { [a]: first, [b]: second, ...rest } = encoding;
  return { ...rest, ...(second && { [a]: second }), ...(first && { [b]: first }) };
}

/** The slots as the figure takes them: a measure by its place among the chart's measures, which the core lists in
 * slot order (`ChartCheck.measures`). */
export function figureSlots(encoding: ChartEncoding): ChartSlots {
  let measures = 0;
  const slots: ChartSlots = {};
  for (const slot of SLOT_NAMES) {
    const pick = encoding[slot];
    if (pick) slots[slot] = pick.coordinate ? { coordinate: pick.coordinate } : { measure: measures++ };
  }
  return slots;
}

/** `encoding` with no measure naming its own value of each analysis: each is read by its quantity's combine
 * strategy (a chart kept from before a quantity had one may still name a value). */
export function byCombine(encoding: ChartEncoding): ChartEncoding {
  return Object.fromEntries(Object.entries(encoding).map(([slot, pick]) =>
    [slot, pick?.measure ? { ...pick, measure: { ...pick.measure, field: null } } : pick])) as ChartEncoding;
}

/** What a page's charts are placed along, and how its fields are said: checkpoints along training, or a session's batches. */
export interface ChartSpace {
  /** The place coordinate, as the core names it. */
  place: string;
  /** What the group it is listed in is called, and what it is. */
  group: string;
  placeHint: string;
  /** What a measure has one value per. */
  per: string;
  /** Whether a measure's change from another checkpoint can be charted. */
  changes: boolean;
}

export const ALONG_TRAINING: ChartSpace = {
  place: PLACE_ALONG_TRAINING, group: "Training", placeHint: "where each checkpoint is along training", per: "analysis", changes: true,
};
/** `batch`: the core's `presentation.BATCH`. */
export const ALONG_BATCHES: ChartSpace = { place: "batch", group: "Batches", placeHint: "the batch that recorded each value", per: "batch", changes: false };

/** A quantity through training (or along another `place`): its value up; with entry axes, each run's entries as a grid (the first axis up,
 * the quantity in colour). */
export function throughTraining(quantity: { name: string; axes: readonly string[] }, field: string | null = null,
  along: string = PLACE_ALONG_TRAINING): ChartEncoding {
  const measure = { measure: { quantity: quantity.name, field } };
  const place = { coordinate: along };
  return quantity.axes[0] ? { x: place, y: { coordinate: quantity.axes[0] }, colour: measure } : { x: place, y: measure };
}

/** What each coordinate is called on the page: the place along training as checkpoints are placed (`iteration`,
 * `fraction of training`), a setting by its short name (as the tree's columns), an entry axis as itself. */
export function coordinateNames(along: AxisKind, settings: AnalysisSetting[]): ReadonlyMap<string, string> {
  return new Map([[PLACE_ALONG_TRAINING, along === "share" ? "fraction of training" : "iteration"], ...settingLabels(settings)]);
}

/** A coordinate's name on the page (`names`, else itself). */
export function coordinateText(name: string, names: ReadonlyMap<string, string>): string {
  return names.get(name) ?? name;
}

/** What a measure is called: `acc`, `norm[fc1]`, `acc (max)`; a change `Δacc (vs previous)`, `Δnorm (vs final, relative)`.
 * Its value of each analysis is said only when asked for (`field`). */
export function measureText(measure: ChartMeasureAsked): string {
  const value = measure.entry ? `${measure.quantity}[${measure.entry}]` : measure.quantity;
  const of = measure.field ? ` (${measure.field})` : "";
  if (!measure.change) return `${value}${of}`;
  return `Δ${value} (vs ${measure.change}${measure.distance === "relative" ? ", relative" : ""})${of}`;
}

/** What a chart is called, "y vs x": its measures, over what they are kept (training, settings, entry axes), against
 * each other, or a measure's distribution. */
export function chartTitle(encoding: ChartEncoding, names: ReadonlyMap<string, string>): string {
  const named = SLOT_NAMES.flatMap((slot) => (encoding[slot]?.measure ? [measureText(encoding[slot]!.measure!)] : []));
  const over = POSITIONAL.flatMap((slot) => (encoding[slot]?.coordinate ? [coordinateText(encoding[slot]!.coordinate!, names)] : []));
  if (named.length === 0) return over.join(" × ") || "empty chart";
  if (over.length === 0) {
    return named.length === 1 ? `${named[0]} distribution` : `${named[1]} vs ${named[0]}${named[2] ? ` and ${named[2]}` : ""}`;
  }
  return `${named.join(", ")} vs ${over.join(" × ")}`;
}

/** The values a chart of one measure through training is of, as `/presentation/analysis/values` takes them (its
 * numbers, a row per run): a quantity (or one entry) without a change; null for any other chart. */
export function valuesOf(check: ChartCheck): { quantity: string; field: string | null; entry: string | null } | null {
  const [measure] = check.measures;
  if (check.form !== "lines" || check.measures.length !== 1 || check.keep.length !== 1 || check.keep[0] !== PLACE_ALONG_TRAINING) return null;
  if (!measure || measure.change !== null) return null;
  return { quantity: measure.quantity, field: measure.field, entry: measure.entry };
}
