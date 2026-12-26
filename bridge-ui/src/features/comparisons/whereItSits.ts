/** Where a part sits in its whole (the bridge's `within` reading of a side against the baseline): the whole's
 * configurations as bars by score with the part among them, its place in a line, and what it changed from the
 * session file it was run from. Pure. */

import type { Against, Sides } from "./sides";
import type { Overview } from "./overview/overview";

type Within = NonNullable<Against["within"]>;
type Score = NonNullable<Sides["cells"][number]["score"]>;

/** How a configuration of the whole stands against the part, where the bridge judged the two. */
export type Stands = "clearly ahead" | "clearly behind" | "about equal" | "ahead · one run each" | "behind · one run each";

/** A configuration of the whole on its bar. */
export interface SitsBar {
  cell: number;
  /** The part itself. */
  part: boolean;
  score: Score | null;
  /** How far along the scores' track its bar reaches: 0 the least score among them, 1 the most (null: no score). */
  along: number | null;
  /** How it stands against the part (null: the part itself, or one the bridge gave no verdict for: it judges the
   * part against the nearest of the rest). */
  stands: Stands | null;
}

/** The whole's configurations (the rest's cells and the part), the best first by what scores them (one with no
 * score last), each saying how it stands against the part where the bridge judged them. */
export function sitsBars(answer: Pick<Sides, "cells" | "outcome">, within: Within): SitsBar[] {
  const higher = answer.outcome?.higher_is_better !== false;
  const score = (cell: number) => answer.cells[cell]?.score ?? null;
  const means = [within.part, ...within.rest].flatMap((cell) => score(cell)?.mean ?? []);
  const [least, most] = [Math.min(...means), Math.max(...means)];
  const judged = new Map(within.nearest.map((near) => [near.cell, near.verdict]));
  const stands = (cell: number): Stands | null => {
    const verdict = judged.get(cell);
    if (!verdict || verdict.verdict === "unknown") return null;
    if (verdict.verdict === "about") return "about equal";
    if (verdict.better === null || verdict.better === undefined) return null;
    const ahead = verdict.better === cell;
    return verdict.verdict === "one_run" ? (ahead ? "ahead · one run each" : "behind · one run each") : ahead ? "clearly ahead" : "clearly behind";
  };
  const bars = [within.part, ...within.rest].map((cell): SitsBar => {
    const mine = score(cell);
    return {
      cell, part: cell === within.part, score: mine, stands: cell === within.part ? null : stands(cell),
      along: mine === null ? null : most === least ? 1 : (mine.mean - least) / (most - least),
    };
  });
  const rank = (bar: SitsBar) => (bar.score === null ? Infinity : higher ? -bar.score.mean : bar.score.mean);
  // Of two with one score, the part first.
  return bars.map((bar, at) => ({ bar, at })).sort((a, b) => rank(a.bar) - rank(b.bar) || a.at - b.at).map(({ bar }) => bar);
}

/** The part's place among the whole's configurations, in a line: `place 2 of 7 · ahead of 4 · clearly of 0`, and
 * how many of the rest are clearly ahead of it. */
export function placeSays(within: Within): string {
  const place = within.place === null || within.place === undefined ? "no score to place it by" : `place ${within.place} of ${within.of + 1}`;
  return [place, `ahead of ${within.ahead}`, `clearly of ${within.clear}`, ...(within.behind ? [`${within.behind} clearly ahead of it`] : [])].join(" · ");
}

/** A value and what set it (a file, by its path; or how it came about: `vary`, `override`, `session`). */
export interface SetValue {
  value: unknown;
  present: boolean;
  /** What kind of thing set it (`session`, `vary`, `override`, ...; null: not known). */
  kind: string | null;
  /** The file that sets it (null: none does: filled in when launched, or the code's default). */
  file: string | null;
}

/** A setting the part changed from the session file: the file's value as written, and the part's own. */
export interface ChangedSetting {
  fact: number;
  address: string;
  /** As the file writes it (null: not read here: the ring's overview does not place the file). */
  written: SetValue | null;
  /** As the part ran it (several: its runs do not agree; none: not said). */
  ran: SetValue[];
}

/** What the part changed from the session file it is under (`within.changed`; null: the whole is no session
 * file): each setting with the file's value (as the ring's overview reads the file as written: `overview`) and
 * the part's own (the answer's `differences`: its side's values), each with the file that sets it. */
export function changedFromFile(answer: Pick<Sides, "sides" | "cells" | "facts" | "starts" | "differences">, within: Within,
  overview: Pick<Overview, "starts" | "facts" | "configurations"> | null): ChangedSetting[] | null {
  if (within.changed === null || within.changed === undefined) return null;
  const partSide = answer.sides.findIndex((side) => side.cells.includes(within.part));
  const whole = answer.sides.find((side) => side.cells.includes(within.rest[0] ?? -1)) ?? answer.sides.find((side, index) => index !== partSide && side.files.length > 0);
  // The file as written: the whole's starting point that the part's configuration grew from, as the overview places it.
  const starts = new Set((whole?.files ?? []).flatMap((start) => (start === null ? [] : answer.starts[start]?.configuration ?? [])));
  const start = overview?.starts.find((each) => starts.has(overview.configurations[each.configuration]?.key ?? ""));
  return within.changed.map((fact) => {
    const address = answer.facts[fact]?.address ?? "?";
    const at = overview?.facts.findIndex((each) => each.address === address) ?? -1;
    const written = start && at >= 0 ? start.written[at] : undefined;
    const ran = answer.differences.find((item) => item.fact === fact)?.values[partSide] ?? [];
    return {
      fact, address,
      written: written ? { value: written.value, present: written.present, kind: written.origin?.kind ?? null, file: written.origin?.file ?? null } : null,
      ran: ran.map((value) => ({ value: value.value, present: value.present, kind: value.origin?.kind ?? null, file: value.node ? value.node.replace(/^file:/, "") : null })),
    };
  });
}
