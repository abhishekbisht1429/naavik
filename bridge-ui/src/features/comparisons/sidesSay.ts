/** Sides compared, in words: how a side and the baseline are related, what sets them apart, and how the side
 * reads against the baseline, as `naavik compare --side` says them at the prompt (`comparison.commands`), so that
 * the page and the prompt say the same. Pure. */

import { plural } from "../missions/describe";
import type { Against } from "./sides";

type Format = (value: number) => string;
/** The settings at these places among the answer's `facts`, named. */
type Settings = (facts: readonly number[]) => string;

/** A graph node as a sentence names it: a file by its path, a launch as "the launch <id>". */
export function nodeName(node: string): string {
  const at = node.indexOf(":");
  const [namespace, name] = at < 0 ? ["", node] : [node.slice(0, at), node.slice(at + 1)];
  return namespace === "launch" ? `the launch ${name}` : name;
}

/** What a file picked is, as the bridge read it (`PickView.kind`). */
const FILE_KINDS: Record<string, string> = { mission_file: "mission file", session_file: "session file", included_file: "included file" };

/** What a side's targets name, in a few words: its experiments by their launch (`2 experiments of launch <id>`),
 * its launches, tags and files (each file as the bridge read it, once it has: `kinds`, by target; its path as
 * `path` writes it: whole unless a line has no room for it). */
export function targetsSay(targets: readonly string[], kinds: ReadonlyMap<string, string> = new Map(),
  path: (file: string) => string = (file) => file): string {
  const of = (prefix: string) => targets.filter((target) => target.startsWith(prefix)).map((target) => target.slice(prefix.length));
  const launches = new Map<string, number>();
  for (const experiment of of("experiment:")) {
    const launch = experiment.slice(0, experiment.indexOf("/"));
    launches.set(launch, (launches.get(launch) ?? 0) + 1);
  }
  return [
    ...[...launches].map(([launch, count]) => `${plural(count, "experiment")} of launch ${launch}`),
    ...of("launch:").map((launch) => `launch ${launch}`),
    ...of("tag:").map((tag) => `tag ${tag}`),
    ...of("file:").map((file) => `${FILE_KINDS[kinds.get(`file:${file}`) ?? ""] ?? "file"} ${path(file)}`),
  ].join(" + ");
}

/** How `side` and the baseline (`base`) are related, in a sentence; `named`: how a graph node they share is said. */
export function relatedSays(related: Against["related"], side: string, base: string, named: (node: string) => string = nodeName): string {
  const { kind, common, stages, shared } = related;
  if (kind === "same") return `${side} and ${base} stand for the same ${common.length ? "runs" : "thing"}`;
  if (kind === "under" || kind === "holds") {
    const [part, whole] = kind === "under" ? [side, base] : [base, side];
    return `${part} is part of ${whole}: read against the rest of it`;
  }
  if (kind === "overlap") return `${side} and ${base} share ${plural(common.length, "run")}, counted on neither`;
  if (kind === "stage" && stages[0]) {
    const [later, earlier] = stages[0].forward ? [side, base] : [base, side];
    return stages[0].relation === "analyses" ? `${later} analyses ${earlier}` : `${later} was trained from ${earlier}`;
  }
  if (kind === "side_by_side" && shared[0]) return `${side} and ${base} are side by side under ${named(shared[0])}`;
  return `nothing in this checkout joins ${side} and ${base}`;
}

/** What sets a side and the baseline apart, in a sentence; null where that is said elsewhere (one is a part of the
 * other) or no setting differs. `named`: how many settings a list may name; a longer one is said by its count (the
 * prompt names them all; a panel that lists them under the sentence names a few). */
export function apartSays(against: Pick<Against, "apart" | "mixed" | "within">, settings: Settings, named = Infinity): string | null {
  const { apart, mixed } = against;
  if (against.within) return null;
  const said = (facts: readonly number[]) => (facts.length > named ? plural(facts.length, "setting") : settings(facts));
  if (mixed.length) {
    return `No one setting sets them apart: ${said(mixed)} var${mixed.length === 1 ? "ies" : "y"} inside a side`
      + (apart.length ? `; ${said(apart)} differ${apart.length === 1 ? "s" : ""} between them.` : ".");
  }
  return apart.length ? `They differ in ${said(apart)}${apart.length === 1 ? " alone" : ""}.` : null;
}

/** How the matched pairs went, in a sentence: how many pairs and what each differs in, those `side` is ahead in
 * and past the noise, those `base` is ahead in past it, and the median of how much better `side` is. */
export function matchedSays(matched: NonNullable<Against["matched"]>, side: string, base: string, settings: Settings, format: Format): string {
  const differing = matched.facts.length === 0 ? "nothing (the same configuration on both sides)"
    : `${settings(matched.facts)}${matched.facts.length === 1 ? " alone" : ""}`;
  const gain = matched.gain === null || matched.gain === undefined ? ""
    : `; ${format(Math.abs(matched.gain))} ${matched.gain >= 0 ? "better" : "worse"} (median)`;
  return `${plural(matched.pairs.length, "pair")} of configurations, each differing in ${differing}: ${side} ahead in ${matched.ahead} of `
    + `${matched.of}, past the noise in ${matched.clear}; ${base} ahead past the noise in ${matched.behind}${gain}.`;
}

/** Where a run (`name`: its configuration) sits among the rest of what it is part of, in a sentence. */
export function withinSays(within: NonNullable<Against["within"]>, name: string): string {
  const place = within.place === null || within.place === undefined ? "" : ` is ${within.place} of ${within.of + 1} by its mean:`;
  return `${name}${place} ahead of ${within.ahead} of ${plural(within.of, "other")} (${within.clear} of them past the noise); `
    + `${within.behind} of them ahead of it past the noise.`;
}

/** Why a side has no verdict, in a sentence (the bridge's own, as a sentence is written). */
export function reasonSays(reason: string): string {
  return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}${/[.!?]$/.test(reason) ? "" : "."}`;
}

/** How a side reads against the baseline, in a few words (the line of the side says it): how far apart their
 * settings are, then the reading. `mine`: the side's cells (a verdict's better one is a cell). */
export function readingShort(against: Against, mine: readonly number[], format: Format): string {
  const apart = against.apart.length && !against.within ? [`${plural(against.apart.length, "setting")} apart`] : [];
  return [...apart, readShort(against, mine, format)].join(" · ");
}

/** How a side reads against the baseline in a glance: whether it is ahead of it or behind it past the noise (of
 * matched pairs: in more of them than the baseline is); null: neither, or nothing says. */
export function readingTone(against: Against, mine: readonly number[]): "ahead" | "behind" | null {
  if (against.reason) return null;
  if (against.matched) {
    const { clear, behind } = against.matched;
    return clear > behind ? "ahead" : behind > clear ? "behind" : null;
  }
  const verdict = against.verdict;
  if (!verdict || verdict.verdict !== "better" || verdict.better === null || verdict.better === undefined) return null;
  return mine.includes(verdict.better) ? "ahead" : "behind";
}

/** The reading alone, in a few words. */
export function readShort(against: Against, mine: readonly number[], format: Format): string {
  if (against.reason) {
    const said: Record<string, string> = {
      same_runs: "the same runs", unread: "not read", not_alternatives: "not two alternatives", analyses: "one analyses the other",
    };
    return said[against.reading] ?? "no verdict";
  }
  if (against.matched) {
    const { ahead, of, clear, gain } = against.matched;
    if (of === 0) return "no pair scored on both sides";
    const median = gain === null || gain === undefined ? "" : ` · median ${gain >= 0 ? "+" : "−"}${format(Math.abs(gain))}`;
    return `ahead in ${ahead} of ${of} · clearly in ${clear}${median}`;
  }
  if (against.within) {
    const { place, of } = against.within;
    return place === null || place === undefined ? "a part of it" : `${place} of ${of + 1} in it`;
  }
  const verdict = against.verdict;
  const lead = against.reading === "best_of_each" ? "best of each: " : "";
  if (!verdict || verdict.verdict === "unknown" || verdict.difference === null || verdict.difference === undefined) return `${lead}no verdict`;
  if (verdict.verdict === "about") return `${lead}about equal`;
  const ahead = verdict.better !== null && verdict.better !== undefined && mine.includes(verdict.better);
  return `${lead}${ahead ? "ahead" : "behind"} by ${format(Math.abs(verdict.difference))}${verdict.verdict === "one_run" ? " (one run each)" : ""}`;
}
