/** A program's raw output (`output.text` events) as a terminal shows it:
 * the chunks not yet shown, numbered from the stream's start, so a
 * terminal writes each once and memory stays bounded however long the
 * output is followed (the terminal keeps its own scrollback). */

import type { StreamBatch } from "../api/stream";

export interface Output {
  /** Changes when what came before is gone (`reset`): start a new screen. */
  generation: number;
  /** The number of the first chunk kept. */
  first: number;
  chunks: string[];
}

export const NO_OUTPUT: Output = { generation: 0, first: 0, chunks: [] };

/** The most chunks kept (each at most 64 KiB) until a terminal shows them. */
export const KEPT_CHUNKS = 256;

export function foldOutput(output: Output, batch: StreamBatch): Output {
  const texts = batch.events.flatMap((event) => (typeof event.data.text === "string" ? [event.data.text] : []));
  const base = batch.reset ? { generation: output.generation + 1, first: 0, chunks: [] } : output;
  const chunks = [...base.chunks, ...texts];
  const dropped = Math.max(0, chunks.length - KEPT_CHUNKS);
  return { generation: base.generation, first: base.first + dropped, chunks: chunks.slice(dropped) };
}
