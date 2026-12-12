/** The results page's charts chosen by their axes: what can go across (x); then, given it, what can go up (y);
 * then, given both, a third (z). A complete choice is a chart (`chartOf`): a value alone (1-D) is its spread
 * over the analyses picked; two or three axes are the charts they make. Pure: the Add chart dialog is a view
 * of it. */

import type { AnalysisQuantity } from "../../api/analysis";
import type { ChartSpec } from "./ResultsCharts";
import type { Layable } from "./resultsTable";

/** What an axis of a chart shows. */
export type ChartAxis =
  /** The training: each analysis at its checkpoint's place along it. */
  | { kind: "training" }
  /** A single value, or one entry of a quantity with an axis (`norm/fc1`). */
  | { kind: "value"; name: string }
  /** The entries of a quantity with an axis (its layers, say). */
  | { kind: "entries"; quantity: string }
  /** A quantity with an axis: the value of each of its entries. */
  | { kind: "each-entry"; quantity: string }
  /** How far a quantity moved between checkpoints (every entry of it together). */
  | { kind: "moved"; quantity: string }
  /** A setting the analyses differ in. */
  | { kind: "setting"; name: string };

/** One axis as a choice: its key (unique among choices), what it is called, and the group it is listed in. */
export interface AxisChoice {
  key: string;
  label: string;
  group: string;
  axis: ChartAxis;
}

/** What the axes are chosen from: everything the analyses measured, and the settings they can be laid over. */
export interface AxesOf {
  quantities: AnalysisQuantity[];
  settings: Layable[];
}

/** What a complete choice of axes makes: the chart's kind and what it shows. */
export type ChartMade = Pick<ChartSpec, "quantity" | "entry" | "kind"> & Partial<Pick<ChartSpec, "laidOut" | "against">>;

const TRAINING: AxisChoice = { key: "training", label: "training (each checkpoint's place along it)", group: "Training", axis: { kind: "training" } };

/** Every single value: each quantity without an axis, and each entry of one with an axis. */
function values({ quantities }: AxesOf): AxisChoice[] {
  return quantities.flatMap((each) => (each.axis
    ? each.entries.map((entry) => valueChoice(`${each.name}/${entry}`, `${each.name} · ${entry}`))
    : [valueChoice(each.name, each.name)]));
}

const valueChoice = (name: string, label: string): AxisChoice => ({ key: `value:${name}`, label, group: "Measured", axis: { kind: "value", name } });

const withAxis = ({ quantities }: AxesOf) => quantities.filter((each) => each.axis !== null);

function entries(axes: AxesOf): AxisChoice[] {
  return withAxis(axes).map((each) => ({ key: `entries:${each.name}`, label: `${each.axis} (of ${each.name})`, group: "Entries", axis: { kind: "entries", quantity: each.name } }));
}

function eachEntry(quantity: AnalysisQuantity): AxisChoice {
  return { key: `each-entry:${quantity.name}`, label: `${quantity.name}, each ${quantity.axis}`, group: "Measured", axis: { kind: "each-entry", quantity: quantity.name } };
}

function moved({ quantities }: AxesOf): AxisChoice[] {
  return quantities.map((each) => ({ key: `moved:${each.name}`, label: `how far ${each.name} moved`, group: "Change", axis: { kind: "moved", quantity: each.name } }));
}

function settings({ settings: layable }: AxesOf): AxisChoice[] {
  return layable.map((each) => ({ key: `setting:${each.name}`, label: each.label, group: "Settings", axis: { kind: "setting", name: each.name } }));
}

const quantityNamed = (axes: AxesOf, name: string) => axes.quantities.find((each) => each.name === name);

/** What can go across. */
export function xChoices(axes: AxesOf): AxisChoice[] {
  return [TRAINING, ...values(axes), ...entries(axes), ...settings(axes)];
}

/** What can go up, given what is across (none: nothing can). */
export function yChoices(x: ChartAxis, axes: AxesOf): AxisChoice[] {
  switch (x.kind) {
    case "training": return [...values(axes), ...moved(axes), ...entries(axes)];
    case "entries": {
      const quantity = quantityNamed(axes, x.quantity);
      return quantity ? [eachEntry(quantity)] : [];
    }
    case "value": return values(axes).filter((each) => each.key !== `value:${x.name}`);
    case "setting": return [...values(axes), ...settings(axes).filter((each) => each.key !== `setting:${x.name}`)];
    default: return [];
  }
}

/** Whether a chart needs something up: all but a value alone (its spread) do. */
export function needsY(x: ChartAxis): boolean {
  return x.kind !== "value";
}

/** What can go third, given what is across and up (none: nothing can). */
export function zChoices(x: ChartAxis, y: ChartAxis, axes: AxesOf): AxisChoice[] {
  if (x.kind === "training" && y.kind === "entries") {
    const quantity = quantityNamed(axes, y.quantity);
    return quantity ? [eachEntry(quantity)] : [];
  }
  if (x.kind === "value" && y.kind === "value") return values(axes).filter((each) => each.key !== `value:${x.name}` && each.key !== `value:${y.name}`);
  if (x.kind === "setting" && y.kind === "setting") return values(axes);
  return [];
}

/** Whether a chart needs a third axis: entries up need the quantity whose they are; two settings, a value. */
export function needsZ(x: ChartAxis, y: ChartAxis): boolean {
  return (x.kind === "training" && y.kind === "entries") || (x.kind === "setting" && y.kind === "setting");
}

/** The quantity a single value is of, and its entry (null: the value is the quantity's own). */
export function valueOf(name: string, quantities: AnalysisQuantity[]): { quantity: string; entry: string | null } {
  if (quantities.some((each) => each.name === name)) return { quantity: name, entry: null };
  const cut = name.lastIndexOf("/");
  return cut < 0 ? { quantity: name, entry: null } : { quantity: name.slice(0, cut), entry: name.slice(cut + 1) };
}

/** The chart `x`, `y` and `z` make (null: not a chart yet, or not one at all). */
export function chartOf(x: ChartAxis, y: ChartAxis | null, z: ChartAxis | null, axes: AxesOf): ChartMade | null {
  const one = (name: string) => valueOf(name, axes.quantities);
  if (y === null) return x.kind === "value" && z === null ? { kind: "spread", ...one(x.name) } : null;
  if (x.kind === "training") {
    if (y.kind === "value" && z === null) return { kind: "through", ...one(y.name) };
    if (y.kind === "moved" && z === null) return { kind: "moved", quantity: y.quantity, entry: null };
    if (y.kind === "entries" && z?.kind === "each-entry" && z.quantity === y.quantity) return { kind: "each-run", quantity: y.quantity, entry: null };
    return null;
  }
  if (x.kind === "entries") {
    return y.kind === "each-entry" && y.quantity === x.quantity && z === null ? { kind: "at-point", quantity: x.quantity, entry: null } : null;
  }
  if (x.kind === "value") {
    if (y.kind !== "value" || (z !== null && z.kind !== "value")) return null;
    return { kind: "against", quantity: one(x.name).quantity, entry: null, against: { x: x.name, y: y.name, z: z?.name ?? null, colourBy: null } };
  }
  if (x.kind === "setting") {
    if (y.kind === "value" && z === null) return { kind: "over-settings", ...one(y.name), laidOut: { rows: x.name, columns: null, fixed: {} } };
    if (y.kind === "setting" && z?.kind === "value") return { kind: "over-settings", ...one(z.name), laidOut: { rows: y.name, columns: x.name, fixed: {} } };
  }
  return null;
}
