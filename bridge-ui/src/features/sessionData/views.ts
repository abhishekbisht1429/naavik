/** What a recorded value (`session.data_saved`) can be drawn as, and the
 * arithmetic of drawing it: slicing a tensor to what a chart shows,
 * binning a histogram, an image's pixels. */

import type { StreamBatch, StreamedEvent } from "../../api/stream";
import type { NdArray } from "./npy";

/** One data file `data_recorder` wrote (a `session.data_saved` event). */
export interface DataSaved {
  name: string;
  iteration: number;
  /** Relative to the session directory. */
  path: string;
  kind: "tensor" | "table";
  shape: number[];
  dtype: string | null;
  columns: string[] | null;
  /** The chart the config suggests. */
  view: string | null;
}

/** The data files written so far, with a stream's next batch: appended
 * once per batch (a long run writes many); an iteration recorded again (a
 * resumed run) is there twice, its latest last. */
export function foldSaved(saved: DataSaved[], batch: StreamBatch): DataSaved[] {
  const added = batch.events.map(dataSaved).filter((file): file is DataSaved => file !== null);
  return batch.reset ? added : added.length ? saved.concat(added) : saved;
}

/** Each recorded name (in first-recorded order) and its files by
 * iteration, oldest first; an iteration recorded again is its latest file. */
export function recordedNames(saved: DataSaved[]): { name: string; files: DataSaved[] }[] {
  const byName = new Map<string, Map<number, DataSaved>>();
  for (const file of saved) {
    const files = byName.get(file.name) ?? new Map<number, DataSaved>();
    files.set(file.iteration, file);
    byName.set(file.name, files);
  }
  return [...byName].map(([name, files]) => ({ name, files: [...files.values()].sort((a, b) => a.iteration - b.iteration) }));
}

/** The charts there are, in the order offered. */
export const VIEWS = ["line", "heatmap", "image", "histogram", "table"] as const;
export type View = (typeof VIEWS)[number];

export const VIEW_LABELS: Record<View, string> = {
  line: "Line", heatmap: "Heatmap", image: "Image", histogram: "Histogram", table: "Table",
};

/** `SessionDataSaved.kind` of a tensor in events stored before it was "tensor". */
const EARLIER_TENSOR_KIND = "array";

/** The event's data as a `DataSaved`; null when it is not one. */
export function dataSaved(event: StreamedEvent): DataSaved | null {
  const data = event.data;
  const kind = data.kind === EARLIER_TENSOR_KIND ? "tensor" : data.kind;
  if (event.type !== "session.data_saved" || typeof data.name !== "string" || typeof data.path !== "string"
    || typeof data.iteration !== "number" || (kind !== "tensor" && kind !== "table")) return null;
  const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : null);
  return {
    name: data.name, iteration: data.iteration, path: data.path, kind,
    shape: Array.isArray(data.shape) ? data.shape.map(Number) : [],
    dtype: typeof data.dtype === "string" ? data.dtype : null,
    columns: strings(data.columns),
    view: typeof data.view === "string" ? data.view : null,
  };
}

/** An image's channels: CHW with 1, 3 or 4 channels, or HW. */
function imageShape(shape: number[]): { channels: number; height: number; width: number } | null {
  if (shape.length === 2) {
    const [height = 0, width = 0] = shape;
    return { channels: 1, height, width };
  }
  const [channels = 0, height = 0, width = 0] = shape;
  return shape.length === 3 && [1, 3, 4].includes(channels) ? { channels, height, width } : null;
}

/** The charts that can draw `saved`. A tensor of any rank draws as a line
 * or heatmap of a slice (the leading axes chosen by sliders). */
export function viewsFor(saved: Pick<DataSaved, "kind" | "shape">): View[] {
  const views: View[] = [];
  if (saved.kind === "table") return VIEWS.filter((view) => ["table", "line", "histogram"].includes(view));
  const rank = saved.shape.length;
  if (rank >= 1) views.push("line");
  if (rank >= 2) views.push("heatmap");
  if (imageShape(saved.shape)) views.push("image");
  views.push("histogram");
  if (rank <= 2) views.push("table");
  return VIEWS.filter((view) => views.includes(view));
}

/** The chart `saved` opens as: the config's when it can draw it, else one
 * chosen from its shape. */
export function suggestedView(saved: DataSaved): View {
  const possible = viewsFor(saved);
  if (possible.includes(saved.view as View)) return saved.view as View;
  if (saved.kind === "table") return "table";
  const rank = saved.shape.length;
  if (rank === 0) return "table";
  if (rank === 1) return "line";
  if (rank === 3 && possible.includes("image")) return "image";
  return "heatmap";
}

/** How many trailing axes a view draws; the rest are chosen by sliders. */
export function drawnAxes(view: View, shape: number[]): number {
  switch (view) {
    case "line": return Math.min(1, shape.length);
    case "heatmap": return Math.min(2, shape.length);
    case "image": return shape.length;
    case "table": return shape.length;
    case "histogram": return shape.length;
  }
}

/** The values of `array` with its leading axes fixed at `at` (one index
 * each), and the shape of what remains. */
export function sliceOf(array: NdArray, at: number[]): { shape: number[]; values: Float64Array } {
  const fixed = at.length;
  const rest = array.shape.slice(fixed);
  const size = rest.reduce((product, length) => product * length, 1);
  let offset = 0;
  array.shape.slice(0, fixed).forEach((length, axis) => {
    offset = offset * length + Math.min(Math.max(at[axis] ?? 0, 0), length - 1);
  });
  return { shape: rest, values: array.values.subarray(offset * size, offset * size + size) };
}

export interface Histogram {
  /** `bins + 1` edges, increasing. */
  edges: number[];
  counts: number[];
  /** Values left out: NaN or infinite. */
  nonfinite: number;
}

/** `values` counted in `bins` equal bins over `over` (by default their
 * least to greatest finite value; the last bin includes its upper edge, a
 * value outside it is left out as if not finite). */
export function histogram(values: Iterable<number> & { length: number }, bins: number, over: [number, number] | null = null): Histogram {
  const range = over ?? finiteRange(values);
  let nonfinite = 0;
  if (range === null) return { edges: [], counts: [], nonfinite: values.length };
  const [low, high] = range;
  for (const value of values) if (!Number.isFinite(value) || value < low || value > high) nonfinite += 1;
  const count = Math.max(1, Math.floor(bins));
  if (high === low) return { edges: [low - 0.5, high + 0.5], counts: [values.length - nonfinite], nonfinite };
  const width = (high - low) / count;
  const counts = new Array<number>(count).fill(0);
  for (const value of values) {
    if (Number.isFinite(value) && value >= low && value <= high) {
      const bin = Math.min(count - 1, Math.floor((value - low) / width));
      counts[bin] = (counts[bin] ?? 0) + 1;
    }
  }
  return { edges: Array.from({ length: count + 1 }, (_, edge) => low + edge * width), counts, nonfinite };
}

/** The least and greatest finite values; null when there is none. */
export function finiteRange(values: Iterable<number>): [number, number] | null {
  let low = Infinity;
  let high = -Infinity;
  for (const value of values) {
    if (Number.isFinite(value)) {
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  return low === Infinity ? null : [low, high];
}

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, row by row. */
  rgba: Uint8ClampedArray;
  /** The values drawn as 0 and 255: `uint8` as is, any other type scaled
   * from its least to its greatest finite value. */
  scale: [number, number];
}

/** An image's pixels from a CHW (1, 3 or 4 channels) or HW array; null
 * when it is not one. A NaN or infinite value is drawn black. */
export function imagePixels(array: Pick<NdArray, "shape" | "values" | "dtype">, over: [number, number] | null = null): Pixels | null {
  const image = imageShape(array.shape);
  if (!image) return null;
  const { channels, height, width } = image;
  const scale: [number, number] = over ?? (array.dtype === "uint8" ? [0, 255] : finiteRange(array.values) ?? [0, 1]);
  const span = scale[1] - scale[0] || 1;
  const level = (value: number) => (Number.isFinite(value) ? ((value - scale[0]) / span) * 255 : 0);
  const plane = height * width;
  const rgba = new Uint8ClampedArray(plane * 4);
  for (let pixel = 0; pixel < plane; pixel += 1) {
    const at = (channel: number) => level(array.values[channel * plane + pixel] ?? NaN);
    const [red, green, blue] = channels === 1 ? [at(0), at(0), at(0)] : [at(0), at(1), at(2)];
    rgba[pixel * 4] = red;
    rgba[pixel * 4 + 1] = green;
    rgba[pixel * 4 + 2] = blue;
    rgba[pixel * 4 + 3] = channels === 4 ? at(3) : 255;
  }
  return { width, height, rgba, scale };
}
