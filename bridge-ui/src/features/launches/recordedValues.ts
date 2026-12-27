/** What the analyses recorded as the leaves of the results page's tree: a single value, each entry of a dict, or a
 * tensor whole; how a leaf is charted across the checkpoints selected; and its values there, read from the core's
 * charts. Pure: drawn by `ValuesTree`. */

import type { AnalysedCheckpoint, AnalysisQuantity } from "../../api/analysis";
import type { AnalysisChart } from "../../api/presentation";
import { PLACE_ALONG_TRAINING } from "../../ui/figures";
import { settingText } from "../../ui/format";
import { type ChartEncoding, throughTraining } from "./chartEncoding";
import type { AxisKind } from "./experimentTree";
import type { RunAnalysis } from "./resultsTable";

export interface Leaf {
  /** Its name in the tree: the quantity's, and its entry's after "/". */
  name: string;
  quantity: AnalysisQuantity;
  /** The entry of a dict it is (null: the quantity itself). */
  entry: string | null;
  /** One number per analysis; else a tensor, along its axes. */
  single: boolean;
}

export function leavesOf(quantities: readonly AnalysisQuantity[]): Leaf[] {
  return quantities.flatMap((quantity): Leaf[] => (quantity.kind === "family" && quantity.entries.length > 0
    ? quantity.entries.map((entry) => ({ name: `${quantity.name}/${entry}`, quantity, entry, single: true }))
    : [{ name: quantity.name, quantity, entry: null, single: quantity.axes.length === 0 }]));
}

/** What a leaf's chart holds. A number: its value through training. A tensor of several axes: its first two, at one
 * checkpoint (chosen on the chart). A tensor of one axis: that axis through training, or, every checkpoint at one
 * place (`onePlace`), its values along it. */
export function leafEncoding({ quantity, entry, single }: Leaf, onePlace: boolean): ChartEncoding {
  const measure = { measure: { quantity: quantity.name, field: null, ...(entry !== null && { entry }) } };
  if (single) return { x: { coordinate: PLACE_ALONG_TRAINING }, y: measure };
  const [first, second] = quantity.axes.map((axis) => axis.name);
  if (second !== undefined) return { x: { coordinate: second }, y: { coordinate: first! }, colour: measure };
  return onePlace ? { x: { coordinate: first! }, y: measure } : throughTraining({ name: quantity.name, axes: [first!] });
}

/** The places along training the checkpoints are at, as the core places them: iterations, or shares of their run's training. */
export function placesOf(checkpoints: readonly AnalysedCheckpoint[], analyses: readonly RunAnalysis[], along: AxisKind): Set<number> {
  const lengths = new Map(analyses.map(({ run, length }) => [`${run.launch}\u0000${run.experiment}`, length]));
  return new Set(checkpoints.map(({ launch, experiment, iteration }) => {
    const length = along === "share" ? lengths.get(`${launch}\u0000${experiment}`) : null;
    return length ? iteration / length : iteration;
  }));
}

export interface LeafLine {
  /** Whose analyses it is of. */
  name: string;
  points: { at: number; value: number }[];
}

/** A leaf's value along training in `chart` (its quantity's, by the place), a line per run; one with no value left out. */
export function linesOf(chart: AnalysisChart, { quantity, entry }: Leaf): LeafLine[] {
  const axis = quantity.axes[0]?.name;
  return chart.series.filter((series) => entry === null || (axis !== undefined && settingText(series.settings[axis]) === entry)).map((series) => ({
    name: series.name,
    points: series.points.flatMap((point) => {
      const [at, value] = [point.at[0], point.measures[0]?.mean];
      return typeof at === "number" && typeof value === "number" ? [{ at, value }] : [];
    }).sort((a, b) => a.at - b.at),
  })).filter((line) => line.points.length > 0);
}
