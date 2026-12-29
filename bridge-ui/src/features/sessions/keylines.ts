/** The lines of the `iteration_context` keys passed on in an iteration: one
 * per writer -> reader pair, every key it passes together, from the writer's
 * write pin (a step's bottom; a hook's before bar, where its pre-iteration
 * callback writes) down into the reader's read pin (a step's top; a hook's
 * after bar, where its post-iteration callback reads). Pure.
 *
 * A writer is always above its reader: the hooks' before bars, outermost
 * first, then the steps in the order they run, then the hooks' after bars,
 * innermost first (`rows`). A line between steps next to each other goes
 * straight across the gap between them; any other down a track of its own
 * beside the steps, a track shared only by lines whose rows do not meet. */

export interface KeyPair {
  writer: string;
  reader: string;
  keys: string[];
}

/** Each component's row where it writes and where it reads (a step's are one). */
export interface Rows {
  write: Map<string, number>;
  read: Map<string, number>;
  steps: Set<string>;
}

export interface KeyLine extends KeyPair {
  from: number;
  to: number;
  /** Its track beside the steps (0: nearest); null: straight across the gap between two steps. */
  track: number | null;
}

/** The pairs as lines on tracks: the shorter nearer the steps. A pair whose
 * reader is not below its writer is left out (the plan refuses it). */
export function keyLines(pairs: KeyPair[], rows: Rows): KeyLine[] {
  const lines = pairs.flatMap((pair): Omit<KeyLine, "track">[] => {
    const [from, to] = [rows.write.get(pair.writer), rows.read.get(pair.reader)];
    return from !== undefined && to !== undefined && to > from ? [{ ...pair, from, to }] : [];
  });
  const direct = (line: Omit<KeyLine, "track">) =>
    rows.steps.has(line.writer) && rows.steps.has(line.reader) && line.to === line.from + 1;
  const taken: [number, number][][] = [];
  const placed = new Map<Omit<KeyLine, "track">, number | null>();
  const order = [...lines].sort((a, b) => a.to - a.from - (b.to - b.from) || a.from - b.from || a.to - b.to);
  for (const line of order) {
    if (direct(line)) {
      placed.set(line, null);
      continue;
    }
    let track = 0;
    while ((taken[track] ?? []).some(([a, b]) => a <= line.to && line.from <= b)) track += 1;
    (taken[track] ??= []).push([line.from, line.to]);
    placed.set(line, track);
  }
  return lines.map((line) => ({ ...line, track: placed.get(line)! }));
}

/** The lines at each box's one end (`writer`: leaving it; `reader`:
 * reaching it), left to right in the order that keeps them from crossing:
 * the straight ones first, then by track, nearest first. The leftmost runs
 * across furthest from the box. */
export function endsAt(lines: KeyLine[], end: "writer" | "reader"): Map<string, KeyLine[]> {
  const found = new Map<string, KeyLine[]>();
  for (const line of lines) found.set(line[end], [...(found.get(line[end]) ?? []), line]);
  for (const list of found.values()) list.sort((a, b) => (a.track ?? -1) - (b.track ?? -1) || a.from - b.from || a.to - b.to);
  return found;
}
