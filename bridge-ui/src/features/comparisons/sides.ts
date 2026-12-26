/** Runs against runs: what is picked on the Comparisons page as the sides the bridge compares
 * (`/comparisons/sides`: the sides its address says outright; else each launch picked is a side, each tag is one;
 * a side split is a side per configuration it has runs of), and what the answer puts on the mission ring: the
 * sides each configuration's dot wears, and the pairs joined. Pure. */

import type { Model } from "../../api/models";
import { type ComparisonSearch, type SideAsked, sideName } from "./search";

export type Sides = Model<"SidesView">;
export type SideRead = Model<"SideView">;
export type Against = Model<"AgainstView">;
type Verdict = Model<"VerdictView">;

/** A side as picked. */
export interface PickedSide {
  /** Its name: what the bridge is asked by, and what the address keeps (the baseline, the sides split). */
  name: string;
  /** What it is, as the bridge names it (`launch:<id>`, `experiment:<launch id>/<name>`, `tag:<name>`, `file:<path>`). */
  targets: string[];
  /** What was picked: a launch (`experiments`: how many of its experiments were chosen, 0 for all of it), a tag,
   * or (said outright in the address, and neither one whole launch nor one tag) what its targets name. */
  picked: { launch: string; experiments: number } | { tag: string } | { targets: readonly string[] };
  /** Of a side split: the configuration (its key) this part is the runs of, and the side it is a part of. */
  part?: { configuration: string; of: string };
}

/** The whole launch (`kind` "launch") or the tag a side said outright is, when it is nothing else (null: it is not). */
function wholeOf(side: SideAsked, kind: "launch" | "tag"): string | null {
  const [only] = side.targets;
  return side.targets.length === 1 && only!.startsWith(`${kind}:`) ? only!.slice(kind.length + 1) : null;
}

/** Of sides said outright, the whole launches (or the tags) among them: what the page's picker of them shows. */
export function wholeSides(sides: readonly SideAsked[], kind: "launch" | "tag"): string[] {
  return sides.flatMap((side) => wholeOf(side, kind) ?? []);
}

/** `sides` with the whole launches (or the tags) among them made `picked`, as the page's picker of them changes
 * them: one no longer picked is taken out, one newly picked is a side more (named as a launch or tag picked
 * without sides is), every other side stays where it is. */
export function withWhole(sides: readonly SideAsked[], kind: "launch" | "tag", picked: readonly string[]): SideAsked[] {
  const kept = sides.filter((side) => {
    const whole = wholeOf(side, kind);
    return whole === null || picked.includes(whole);
  });
  const had = new Set(wholeSides(kept, kind));
  const names = new Set(kept.map((side) => side.name));
  const more = picked.filter((each) => !had.has(each)).map((each): SideAsked => ({
    name: sideName(kind === "tag" ? `tag:${each}` : each), targets: [`${kind}:${each}`],
  }));
  return [...kept, ...more.filter((side) => !names.has(side.name))];
}

/** The sides picked: those the address says outright; else each launch (the experiments chosen of it, when some
 * are; else all of it), then each tag. The first is the baseline unless another is named. */
export function pickedSides(search: Pick<ComparisonSearch, "mission" | "experiment" | "tag" | "sides">): PickedSide[] {
  if (search.sides?.length) {
    return search.sides.map((side): PickedSide => {
      const [launch, tag] = [wholeOf(side, "launch"), wholeOf(side, "tag")];
      return {
        name: side.name, targets: [...side.targets],
        picked: launch !== null ? { launch, experiments: 0 } : tag !== null ? { tag } : { targets: side.targets },
      };
    });
  }
  const chosen = search.experiment ?? [];
  return [
    ...search.mission.map((launch): PickedSide => {
      const mine = chosen.filter((name) => name.startsWith(`${launch}/`));
      return {
        name: sideName(launch), picked: { launch, experiments: mine.length },
        targets: mine.length ? mine.map((name) => `experiment:${name}`) : [`launch:${launch}`],
      };
    }),
    ...(search.tag ?? []).map((tag): PickedSide => ({ name: sideName(`tag:${tag}`), picked: { tag }, targets: [`tag:${tag}`] })),
  ];
}

/** One configuration as a side: named `name`, its targets its experiments (as the bridge names them:
 * `experiment:<launch id>/<name>`). What a side split is taken apart into, and what a configuration picked for
 * comparison on a mission's overview is. */
export function configurationSide(name: string, experiments: readonly string[]): SideAsked {
  return { name, targets: [...experiments] };
}

/** `sides` with each one named in `split` taken apart: a side per configuration it has runs of, as `whole` (the
 * bridge's answer for `sides`) says them. One with fewer than two, or not answered yet, stays whole. */
export function splitSides(sides: readonly PickedSide[], split: readonly string[], whole: Pick<Sides, "sides" | "cells"> | undefined): PickedSide[] {
  return sides.flatMap((side): PickedSide[] => {
    const read = split.includes(side.name) ? whole?.sides.find((each) => each.name === side.name) : undefined;
    const cells = (read?.cells ?? []).flatMap((cell) => whole!.cells[cell] ?? []);
    if (cells.length < 2) return [side];
    return cells.map((cell) => ({
      ...configurationSide(`${side.name}~${cell.configuration}`, cell.experiments), picked: side.picked,
      part: { configuration: cell.configuration, of: side.name },
    }));
  });
}

/** What `/comparisons/sides` is asked for them: read against `baseline` (when it names one of them; else the
 * first), scored by `outcome` (what the ring is scored by, so that its scores and the verdicts agree). */
export function sidesQuery(sides: readonly PickedSide[], baseline: string | undefined,
  outcome: { tag: string; higher_is_better: boolean; reading: string } | null | undefined):
  { side: string[]; baseline?: string; metric?: string; reading?: string } {
  return {
    side: sides.map((side) => `${side.name}=${side.targets.join(",")}`),
    ...(baseline !== undefined && sides.some((side) => side.name === baseline) ? { baseline } : {}),
    ...(outcome ? { metric: `${outcome.tag}:${outcome.higher_is_better ? "max" : "min"}`, reading: outcome.reading } : {}),
  };
}

/** How long the sides of a request may be said in its address (characters, as they are written there): past it
 * they are sent in its body. Well under what browsers, proxies and servers take of an address (8 kB at the least). */
export const SIDES_IN_ADDRESS = 2000;

/** Whether what `/comparisons/sides` is asked (`sidesQuery`) is too long for an address (a side split into its
 * configurations, sides of many experiments named one by one): asked in a body then, the answer the same. */
export function sidesAskedLong(query: { side: readonly string[] }): boolean {
  return query.side.reduce((length, side) => length + "&side=".length + encodeURIComponent(side).length, 0) > SIDES_IN_ADDRESS;
}

/** The sides each of the ring's configurations wears: for each (by its key, as the mission overview names it:
 * `keys`), the sides (by index) with runs of it. */
export function sidesOnRing(answer: Pick<Sides, "sides" | "cells">, keys: readonly string[]): number[][] {
  const at = new Map(keys.map((key, index) => [key, index]));
  const found: number[][] = keys.map(() => []);
  answer.sides.forEach((side, index) => {
    for (const cell of side.cells) {
      const dot = at.get(answer.cells[cell]?.configuration ?? "");
      if (dot !== undefined && !found[dot]!.includes(index)) found[dot]!.push(index);
    }
  });
  return found;
}

/** A pair joined: the baseline's cell and the side's, the verdict between them (from the baseline's to the
 * side's), and whether the side is clearly ahead in it (its join is drawn gold). */
export interface JoinedPair {
  base: number;
  side: number;
  verdict: Verdict;
  ahead: boolean;
}

/** The cell a side's verdict speaks of: its best, or its only one (when that has no score). */
function verdictCell(side: SideRead): number | null {
  return side.best ?? (side.cells.length === 1 ? side.cells[0]! : null);
}

/** The pairs joined for side `focus` against the baseline: each matched pair; of two configurations compared (or
 * each side's best), that one pair; none where the side has no verdict (it is the baseline, a part of it, or not
 * read against it). */
export function joinedPairs(answer: Pick<Sides, "sides" | "baseline" | "against">, focus: number): JoinedPair[] {
  const against = answer.against[focus];
  const [base, side] = [answer.sides[answer.baseline], answer.sides[focus]];
  if (!against || !base || !side) return [];
  const joined = (from: number, to: number, verdict: Verdict): JoinedPair => ({
    base: from, side: to, verdict,
    ahead: verdict.verdict === "better" && verdict.better !== null && verdict.better !== undefined && side.cells.includes(verdict.better),
  });
  if (against.matched) {
    const { pairs, verdicts } = against.matched;
    return pairs.flatMap((pair, index) => (pair.length === 2 && verdicts[index] ? [joined(pair[0]!, pair[1]!, verdicts[index]!)] : []));
  }
  const [from, to] = [verdictCell(base), verdictCell(side)];
  return against.verdict && !against.reason && from !== null && to !== null ? [joined(from, to, against.verdict)] : [];
}

/** Those pairs on the ring: each by its two configurations' places among `keys` (the same place: one both sides
 * ran); a pair with a configuration the ring does not draw is left out. */
export function pairsOnRing(answer: Pick<Sides, "sides" | "baseline" | "against" | "cells">, focus: number, keys: readonly string[]):
  (JoinedPair & { from: number; to: number })[] {
  const at = new Map(keys.map((key, index) => [key, index]));
  return joinedPairs(answer, focus).flatMap((pair) => {
    const [from, to] = [at.get(answer.cells[pair.base]?.configuration ?? ""), at.get(answer.cells[pair.side]?.configuration ?? "")];
    return from === undefined || to === undefined ? [] : [{ ...pair, from, to }];
  });
}
