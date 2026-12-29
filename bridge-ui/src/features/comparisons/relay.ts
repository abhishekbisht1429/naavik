/** Before and after (a side trained from the other's checkpoints): the two courses' curves on one iteration axis,
 * the later one starting where it was trained from; and what the two came to, in a line. Pure. */

import type { Curves } from "../../api/presentation";
import type { Overview } from "./overview/overview";

/** The iteration the later course was trained from: that of the earlier launches' checkpoint its configurations
 * (`later`: their places among the overview's) name as a setting's value (the overview says the checkpoint a path
 * is of); null where none is named, its folder says no iteration, or they name several. */
export function relayStart(overview: Pick<Overview, "facts">, later: readonly number[], earlier: ReadonlySet<string>): number | null {
  const found = new Set<number | null>();
  for (const fact of overview.facts) {
    for (const configuration of later) {
      const source = fact.values[configuration]?.source;
      if (source && earlier.has(source.launch)) found.add(source.iteration);
    }
  }
  const [only] = [...found];
  return found.size === 1 && only !== null && only !== undefined ? only : null;
}

type Bucket = Curves["lines"][number]["buckets"][number];

/** `curves` as a relay: the later course's lines (`isLater`, by a line's session) moved along the axis to start
 * where it was trained from (`start`; null: not known: after the earlier course's last point). A later course
 * that counts its iterations on from that point already (its first value is not before it) is left where it is.
 * `at`: where the later course starts on the axis (null: one of the two has no line); `known`: by `start`. */
export function relayed(curves: Curves, isLater: (session: string) => boolean, start: number | null): { curves: Curves; at: number | null; known: boolean } {
  const [later, earlier] = [curves.lines.filter((line) => isLater(line.session_id)), curves.lines.filter((line) => !isLater(line.session_id))];
  const firsts = later.flatMap((line) => line.buckets.map((bucket) => bucket.first_value_iteration));
  const lasts = earlier.flatMap((line) => line.buckets.map((bucket) => bucket.last_value_iteration));
  if (!firsts.length || !lasts.length) return { curves, at: null, known: start !== null };
  const at = start ?? Math.max(...lasts);
  // Its own count starts again (before that point): moved to it. It counts on from there: it is there already.
  const by = Math.min(...firsts) >= at && (start !== null || Math.min(...firsts) > at) ? 0 : at;
  if (by === 0) return { curves, at, known: start !== null };
  const moved = (bucket: Bucket): Bucket => ({
    ...bucket, start: bucket.start + by, first_value_iteration: bucket.first_value_iteration + by, last_value_iteration: bucket.last_value_iteration + by,
    low_iteration: bucket.low_iteration === null ? null : bucket.low_iteration + by, high_iteration: bucket.high_iteration === null ? null : bucket.high_iteration + by,
  });
  // A band is of a seed group: the later course's when its lines are.
  const groups = new Set(later.flatMap((line) => (line.group === null || line.group === undefined ? [] : [line.group])));
  return {
    at, known: start !== null,
    curves: {
      ...curves,
      lines: curves.lines.map((line) => (isLater(line.session_id) ? { ...line, buckets: line.buckets.map(moved), removed: line.removed.map((each) => each + by) } : line)),
      bands: curves.bands.map((band) => (groups.has(band.group)
        ? { ...band, buckets: band.buckets.map((bucket) => ({ ...bucket, start: bucket.start + by })), removed: band.removed.map((each) => each + by) } : band)),
    },
  };
}

/** What the two courses came to, in a line: the later one's score, the earlier one's, the difference and whether
 * it is past the noise (`judged`: the verdict's kind between them; undefined: none). `names`: what the two scores
 * are called. */
export function afterBeforeSays(after: number | null, before: number | null, judged: string | undefined, format: (value: number) => string,
  names: readonly [string, string] = ["after", "before"]): string {
  const said = (name: string, score: number | null) => (score === null ? `${name}: no score` : `${name} ${format(score)}`);
  const both = `${said(names[0], after)} · ${said(names[1], before)}`;
  if (after === null || before === null) return both;
  const difference = after - before;
  const noise = judged === "better" ? " past the noise" : judged === "about" ? " within the noise" : judged === "one_run" ? " · one run each: no noise to judge by" : "";
  return `${both} · ${difference >= 0 ? "+" : "−"}${format(Math.abs(difference))}${noise}`;
}
