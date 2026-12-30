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
 * beside the steps, a track shared only by lines whose rows do not meet.
 *
 * The lines that take the same keys from one writer are one bundle: one line
 * out of one pin, down one track, split off to each reader. */

export interface KeyPair {
  writer: string;
  reader: string;
  keys: string[];
  /** The bundle it is of; none: no other reader takes the same keys of its writer. */
  bundle?: string;
}

/** `pairs`, those with the same writer and the same keys as another in a bundle. */
export function bundled(pairs: KeyPair[]): KeyPair[] {
  const name = (pair: KeyPair) => JSON.stringify([pair.writer, ...[...pair.keys].sort()]);
  const sizes = new Map<string, number>();
  for (const pair of pairs) sizes.set(name(pair), (sizes.get(name(pair)) ?? 0) + 1);
  return pairs.map((pair) => (sizes.get(name(pair))! > 1 ? { ...pair, bundle: name(pair) } : pair));
}

/** `lines` by bundle, each where its first is; one in none by itself. */
export function byBundle<Line extends KeyPair>(lines: Line[]): Line[][] {
  const found = new Map<string | Line, Line[]>();
  for (const line of lines) found.set(line.bundle ?? line, [...(found.get(line.bundle ?? line) ?? []), line]);
  return [...found.values()];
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
  for (const line of lines.filter(direct)) placed.set(line, null);
  // A bundle's track reaches down to its last reader.
  const order = byBundle(lines.filter((line) => !direct(line)))
    .map((bundle) => ({ bundle, from: bundle[0]!.from, to: Math.max(...bundle.map((line) => line.to)) }))
    .sort((a, b) => a.to - a.from - (b.to - b.from) || a.from - b.from || a.to - b.to);
  for (const { bundle, from, to } of order) {
    let track = 0;
    while ((taken[track] ?? []).some(([a, b]) => a <= to && from <= b)) track += 1;
    (taken[track] ??= []).push([from, to]);
    for (const line of bundle) placed.set(line, track);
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
