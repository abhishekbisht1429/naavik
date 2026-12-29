/** The data files a session wrote (`session.data_saved` events), as its
 * stream gives them: which values were recorded, at which iterations.
 * (Reading and drawing them is the bridge's and the figure module's.) */

import type { StreamBatch, StreamedEvent } from "../../api/stream";

/** One data file `data_recorder` wrote (a `session.data_saved` event). */
export interface DataSaved {
  name: string;
  iteration: number;
  /** Relative to the session directory. */
  path: string;
  kind: "tensor" | "table" | "picture";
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

/** `SessionDataSaved.kind` of a tensor in events stored before it was "tensor". */
const EARLIER_TENSOR_KIND = "array";

/** The event's data as a `DataSaved`; null when it is not one. */
export function dataSaved(event: StreamedEvent): DataSaved | null {
  const data = event.data;
  const kind = data.kind === EARLIER_TENSOR_KIND ? "tensor" : data.kind;
  if (event.type !== "session.data_saved" || typeof data.name !== "string" || typeof data.path !== "string"
    || typeof data.iteration !== "number" || (kind !== "tensor" && kind !== "table" && kind !== "picture")) return null;
  const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : null);
  return {
    name: data.name, iteration: data.iteration, path: data.path, kind,
    shape: Array.isArray(data.shape) ? data.shape.map(Number) : [],
    dtype: typeof data.dtype === "string" ? data.dtype : null,
    columns: strings(data.columns),
    view: typeof data.view === "string" ? data.view : null,
  };
}
