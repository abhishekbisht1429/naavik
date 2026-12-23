/** A mission's launches at once (`/missions/overview`), as the overview
 * draws it: names for its configurations and launches, its settings in
 * short, the words on each link, the colour of a score, the best so far.
 * Pure: everything the overview's figures say, worked out from the answer. */

import type { Model } from "../../../api/models";
import { shortNumber } from "../../../ui/axis";
import { missionNameOf } from "../../launches/launchIds";

export type Overview = Model<"MissionOverviewView">;
export type OverviewConfiguration = Model<"OverviewConfigurationView">;
export type OverviewLink = Model<"OverviewLinkView">;
export type OverviewLaunch = Model<"OverviewLaunchView">;
export type OverviewExperiment = Model<"OverviewExperimentView">;
export type OverviewFact = Model<"OverviewFactView">;
export type OverviewValue = Model<"OverviewValueView">;
export type OverviewOutcome = Model<"OverviewOutcomeView">;

/** How a run's points are read, as the outcome picker offers them. */
export const READINGS = [
  { value: "mean_last_n", label: "mean of last 5" },
  { value: "last", label: "last" },
  { value: "best", label: "best" },
] as const;

export function readingText(reading: string): string {
  return READINGS.find((item) => item.value === reading)?.label ?? reading;
}

/** What the overview is asked: the outcome (none: the bridge picks one) and the launches (none: all). */
export interface OverviewAsked {
  metric?: string;
  higherIsBetter?: boolean;
  reading?: string;
  launches?: string[];
  /** Score by an outcome from analyses of the launches' checkpoints instead. */
  analysis?: AnalysisAsked;
  /** Of an analysis mission: what its analyses recorded to score by. */
  recorded?: RecordedAsked;
}

/** An analysis mission's outcome: a quantity its analyses recorded, read as `field` of `part`, at each
 * configuration's latest checkpoint analysed or its best. */
export interface RecordedAsked {
  quantity: string;
  field?: string | null;
  part?: string | null;
  checkpoint: "latest" | "best";
  higherIsBetter: boolean;
}

export function overviewQuery(file: string, asked: OverviewAsked) {
  return {
    file,
    ...(asked.metric ? { metric: `${asked.metric}:${asked.higherIsBetter === false ? "min" : "max"}` } : {}),
    ...(asked.reading ? { reading: asked.reading } : {}),
    ...(asked.launches?.length ? { launch: asked.launches } : {}),
    ...analysisQuery(asked.analysis),
    ...(asked.recorded ? {
      quantity: `${asked.recorded.quantity}:${asked.recorded.higherIsBetter ? "max" : "min"}`, checkpoint: asked.recorded.checkpoint,
      ...(asked.recorded.field ? { field: asked.recorded.field } : {}), ...(asked.recorded.part ? { part: asked.recorded.part } : {}),
    } : {}),
  };
}

/** An outcome from analyses, as the page asks it. */
export interface AnalysisAsked {
  file: string | null;
  quantity: string;
  settings: Record<string, unknown>;
  /** Of a family or tensor: one entry (a key, a label); none: their mean. */
  part?: string | null;
  /** How each analysis is read (`mean`, `min`, `max`, `last`); none: its quantity's first. */
  field?: string | null;
  checkpoint: "latest" | "best";
  higherIsBetter: boolean;
}

/** The value the core gives a setting a session lacks (`summary.ABSENT`). */
export const ABSENT = "absent";

/** An analysis's own settings as they are asked by: those it has, a setting its sessions lack left out (the core
 * matches by those), so that an address names it in few words. */
export function askedSettings(settings: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== ABSENT));
}

/** The route's parameters for `asked`. */
export function analysisQuery(asked: AnalysisAsked | undefined): Record<string, string> {
  if (!asked) return {};
  return {
    analysis: asked.file ?? "",
    quantity: `${asked.quantity}:${asked.higherIsBetter ? "max" : "min"}`,
    own: JSON.stringify(asked.settings),
    checkpoint: asked.checkpoint,
    ...(asked.part ? { part: asked.part } : {}),
    ...(asked.field ? { field: asked.field } : {}),
  };
}


// -- names --------------------------------------------------------------------------------------

/** A letter per starting point (A, B, ... Z, AA ...). */
export function startLetter(index: number): string {
  let text = "";
  let left = index;
  do {
    text = String.fromCharCode(65 + (left % 26)) + text;
    left = Math.floor(left / 26) - 1;
  } while (left >= 0);
  return text;
}

/** Each configuration's name: its starting point's letter, 0 for the starting point's own, then the others of
 * that starting point by level, then as first met (A0, A1, ... B0 ...). */
export function configurationNames(overview: Pick<Overview, "configurations" | "starts">): string[] {
  const names: string[] = new Array(overview.configurations.length).fill("");
  overview.starts.forEach((start, startIndex) => {
    const mine = overview.configurations.flatMap((configuration, index) => (configuration.start === startIndex ? [index] : []));
    mine.sort((a, b) => (a === start.configuration ? -1 : b === start.configuration ? 1 : 0)
      || overview.configurations[a]!.level - overview.configurations[b]!.level || a - b);
    mine.forEach((index, position) => { names[index] = `${startLetter(startIndex)}${position}`; });
  });
  return names;
}

/** Each launch's number, from 1 in the order launched. */
export function launchNumbers(overview: Pick<Overview, "launches">): Map<string, number> {
  return new Map(overview.launches.map((launch, index) => [launch.launch, index + 1]));
}

/** Runs (of `runs`) as their curves' lines are known (`launch/name`), each by its configuration's name and its own
 * (`B2 probes/long/002`), with its launch's number where another launch has a run of the same name
 * (`B8 #2 job_0/vit/001`); a line of no run given keeps its own. */
export function runLabels(overview: Pick<Overview, "launches">, runs: readonly Pick<Overview["experiments"][number], "launch" | "name" | "configuration">[],
  names: readonly string[]): { label: (session: string) => string; configurationOf: (session: string) => number | undefined } {
  const numbers = launchNumbers(overview);
  const byId = new Map(runs.map((run) => [`${run.launch}/${run.name}`, run]));
  const runOf = (session: string) => {
    const exact = byId.get(session);
    if (exact) return exact;
    // A line known by its name alone: its run, when only one has that name.
    const named = runs.filter((run) => session === run.name || session.endsWith(`/${run.name}`));
    return named.length === 1 ? named[0] : undefined;
  };
  const shared = (run: (typeof runs)[number]) => runs.some((other) => other !== run && other.name === run.name && other.launch !== run.launch);
  return {
    label: (session) => {
      const run = runOf(session);
      if (!run) return session;
      const number = shared(run) ? numbers.get(run.launch) : undefined;
      return `${names[run.configuration]}${number === undefined ? "" : ` #${number}`} ${run.name}`;
    },
    configurationOf: (session) => runOf(session)?.configuration,
  };
}

/** A session file's name without its folders. */
export function fileShort(path: string): string {
  return path.split("/").pop() ?? path;
}

/** Each starting point's name: its file's, with its version when the file has several. */
export function startNames(overview: Pick<Overview, "starts">): string[] {
  const versions = new Map<string, number>();
  const sources = new Map<string, number>();
  for (const start of overview.starts) {
    versions.set(start.session_file, (versions.get(start.session_file) ?? 0) + 1);
    if (start.source_file) sources.set(start.source_file, (sources.get(start.source_file) ?? 0) + 1);
  }
  const name = (file: string, version: number, count: number) => (count > 1 && version > 1 ? `${fileShort(file)} v${version}` : fileShort(file));
  return overview.starts.map((start) => {
    // An analysis mission's: the training's file it read × its own.
    if (start.source_file) {
      const source = name(start.source_file, start.source_version ?? 1, new Set(overview.starts.filter((each) => each.source_file === start.source_file)
        .map((each) => each.source_version)).size);
      return `${source} × ${name(start.session_file, start.version, new Set(overview.starts.filter((each) => each.session_file === start.session_file)
        .map((each) => each.version)).size)}`;
    }
    return versions.get(start.session_file)! > 1 ? `${fileShort(start.session_file)} v${start.version}` : fileShort(start.session_file);
  });
}

/** Each setting's short name: the last part of its path, longer where two would read alike (`optimizer.lr`). */
export function settingNames(facts: readonly (Pick<OverviewFact, "component" | "path"> & { source?: boolean })[]): string[] {
  // An analysis mission's settings of the training it read: `source lr`.
  const tail = (fact: Pick<OverviewFact, "component" | "path"> & { source?: boolean }, parts: number) => {
    const words = [...(fact.component ? [fact.component] : []), ...fact.path];
    return `${fact.source ? "source " : ""}${words.slice(Math.max(0, words.length - parts)).join(".")}`;
  };
  const parts = facts.map(() => 1);
  for (let round = 0; round < 6; round += 1) {
    const seen = new Map<string, number[]>();
    facts.forEach((fact, index) => {
      const name = tail(fact, parts[index]!);
      seen.set(name, [...(seen.get(name) ?? []), index]);
    });
    const clashing = [...seen.values()].filter((indices) => indices.length > 1).flat();
    if (!clashing.length) break;
    for (const index of clashing) parts[index]! += 1;
  }
  return facts.map((fact, index) => tail(fact, parts[index]!));
}

/** A value in short: numbers as written briefly (3e-4, 2000, 0.05), lists and maps as JSON. */
/** Text in at most about `room` characters, for a label or a row: a path by its last parts
 * (`…/checkpoints/1950`), other long text cut in the middle. Show the whole (`title`) where it is shortened. */
export function shortText(text: string, room = 32): string {
  if (text.length <= room) return text;
  if (text.includes("/")) {
    const parts = text.split("/");
    let kept = parts.pop()!;
    while (parts.length && kept.length + parts[parts.length - 1]!.length + 3 <= room) kept = `${parts.pop()}/${kept}`;
    if (kept.length + 2 <= room) return `…/${kept}`;
  }
  const head = Math.ceil((room - 1) / 2);
  return `${text.slice(0, head)}…${text.slice(text.length - (room - 1 - head))}`;
}

export function valueText(value: unknown, present = true): string {
  if (!present) return "(none)";
  if (typeof value === "number") {
    if (Number.isInteger(value)) return String(value);
    const magnitude = Math.abs(value);
    if (magnitude !== 0 && (magnitude < 1e-2 || magnitude >= 1e5)) {
      const [mantissa, exponent] = value.toExponential().split("e");
      return `${Number(Number(mantissa).toPrecision(3))}e${Number(exponent)}`;
    }
    return String(Number(value.toPrecision(4)));
  }
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "null";
  return JSON.stringify(value);
}

// -- scores -------------------------------------------------------------------------------------

/** How scores are written: digits enough for the largest of `values` (0.761, 76.1, 761). */
export function scoreFormat(values: readonly number[]): (value: number) => string {
  const largest = Math.max(0, ...values.map((value) => Math.abs(value)));
  const digits = largest >= 100 ? 0 : largest >= 10 ? 1 : largest >= 1 ? 2 : 3;
  return (value) => value.toFixed(digits);
}

/** The colours scores are drawn in, worst to best: one ramp (violet, magenta, orange, yellow). */
// One hue, darker worse to lighter better: none of the states' colours (red failed, orange stopped, …), so a score is
// never read as a state.
export const SCORE_RAMP = ["#4a3aa8", "#6a55d8", "#9583f5", "#c3b8ff", "#f1edff"] as const;
/** A configuration with no score. */
export const NO_SCORE = "#4b5573";
/** The best's colour, page-wide: its "★ best" and the path to it. Gold, as no score is (nor a state: yellow waiting is
 * a ring, never a line or a label); white is the selected's. */
export const BEST_COLOUR = "#fde89a";

/** The colour of `value` among scores from `worst` to `best` (lower may be better: `worst` above `best`). */
export function scoreColour(value: number | null | undefined, worst: number, best: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NO_SCORE;
  const share = best === worst ? 1 : Math.min(1, Math.max(0, (value - worst) / (best - worst)));
  const place = share * (SCORE_RAMP.length - 1);
  const low = Math.floor(place);
  const high = Math.min(SCORE_RAMP.length - 1, low + 1);
  return mix(SCORE_RAMP[low]!, SCORE_RAMP[high]!, place - low);
}

/** The letters' colour on `ground` (a `#rrggbb`): dark on a light one, white on a dark one. */
export function inkOn(ground: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(ground.slice(at, at + 2), 16) / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.55 ? "#05060b" : "#ffffff";
}

function mix(a: string, b: string, share: number): string {
  const parts = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const [from, to] = [parts(a), parts(b)];
  return `#${from.map((value, index) => Math.round(value + (to[index]! - value) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** What scores the configurations: the outcome from analyses asked, else the runs' own (null: nothing). */
export function scoring(overview: Pick<Overview, "outcome"> & Partial<Pick<Overview, "analysis">>):
  { tag: string; higher_is_better: boolean } | null {
  if (overview.analysis) return { tag: overview.analysis.quantity, higher_is_better: overview.analysis.higher_is_better };
  return overview.outcome ? { tag: overview.outcome.tag, higher_is_better: overview.outcome.higher_is_better } : null;
}

/** The worst and the best score of the configurations (null: none has one). */
export function scoreRange(overview: Pick<Overview, "configurations" | "outcome"> & Partial<Pick<Overview, "analysis">>):
  { worst: number; best: number } | null {
  const scores = overview.configurations.flatMap((configuration) => (configuration.score ? [configuration.score.mean] : []));
  if (!scores.length) return null;
  const [low, high] = [Math.min(...scores), Math.max(...scores)];
  return scoring(overview)?.higher_is_better === false ? { worst: high, best: low } : { worst: low, best: high };
}

/** Whether `value` is better than `than` by the outcome. */
export function isBetter(outcome: { higher_is_better: boolean } | null | undefined, value: number, than: number): boolean {
  return outcome?.higher_is_better === false ? value < than : value > than;
}

// -- links --------------------------------------------------------------------------------------

/** A link's two ends as drawn: toward the better when its verdict names one, else outward (to the higher level). */
export function linkEnds(link: OverviewLink, configurations: readonly OverviewConfiguration[]): { from: number; to: number } {
  if (link.better !== null && link.better !== undefined) return { from: link.better === link.a ? link.b : link.a, to: link.better };
  const [a, b] = [configurations[link.a]!, configurations[link.b]!];
  return a.level > b.level ? { from: link.b, to: link.a } : { from: link.a, to: link.b };
}

/** Link `index`'s ends as drawn: one on the path to the best along it, from its starting point toward the best
 * (scored or not, better or not); any other by `linkEnds`. */
export function drawnEnds(overview: Pick<Overview, "links" | "configurations" | "path" | "path_links">, index: number): { from: number; to: number } {
  const link = overview.links[index]!;
  if (overview.path_links.includes(index)) {
    const [a, b] = [overview.path.indexOf(link.a), overview.path.indexOf(link.b)];
    if (a >= 0 && b >= 0) return a < b ? { from: link.a, to: link.b } : { from: link.b, to: link.a };
  }
  return linkEnds(link, overview.configurations);
}

/** What changes along a link from `from` to `to`, named: each setting with its value at `to`, and the session file
 * (by the one setting that tells the files apart, else by the files' names). */
export function linkChanges(overview: Pick<Overview, "facts" | "configurations" | "starts" | "launches">, link: OverviewLink,
  from: number, to: number, names: readonly string[] = settingNames(overview.facts)): string[] {
  const text = valueNames(overview);
  const at = (fact: number) => {
    const value = overview.facts[fact]!.values[to]!;
    return `${names[fact]} → ${shortText(text(value.value, value.present))}`;
  };
  const file = !link.file.length ? []
    : link.file.length === 1 ? [at(link.file[0]!)]
      : [`${startNames(overview)[overview.configurations[from]!.start]} → ${startNames(overview)[overview.configurations[to]!.start]}`];
  return [...file, ...link.settings.map(at)];
}

/** What a link's verdict says beside its changes: the gain toward `to` (`+3.1`), about equal (`≈`), one run a side
 * (`+3.1 · 1 run`), or nothing when not known. */
export function verdictText(link: OverviewLink, to: number, format: (value: number) => string): string {
  if (link.difference === null || link.difference === undefined || link.verdict === "unknown") return "";
  const towards = link.b === to ? link.difference : -link.difference;
  const signed = `${towards >= 0 ? "+" : "−"}${format(Math.abs(towards))}`;
  if (link.verdict === "about") return "≈";
  if (link.verdict === "one_run") return `${signed} · 1 run`;
  return signed;
}

/** A verdict said in full: which is better and by how much, at the step both reached, against its noise. */
export function verdictSays(link: Pick<OverviewLink, "verdict" | "difference" | "noise" | "step" | "better">, names: readonly string[], format: (value: number) => string, tag?: string): string {
  if (link.verdict === "unknown" || link.difference === null || link.difference === undefined) return "no verdict: a side has no finished run";
  const better = link.better === null || link.better === undefined ? null : names[link.better];
  const at = link.step !== null && link.step !== undefined ? ` at step ${link.step}, the step both reached` : "";
  const difference = `${format(Math.abs(link.difference))}${link.noise !== null && link.noise !== undefined ? ` ±${format(link.noise)}` : ""}`;
  if (link.verdict === "about") return `about equal${at}: ${difference} apart, within twice its noise`;
  if (link.verdict === "one_run") return `${better} better by ${difference}${at} (${tag ?? "score"}; one run a side: no noise to judge by)`;
  return `${better} better by ${difference}${at}`;
}

/** The verdict between configurations `a` and `b` (from `a` to `b`: `difference` is b's less a's): their link's,
 * when they are linked (at the step both reached); else by their scores, by the same rule (better by more than twice
 * the difference's noise; one run a side: by their means), `step` null as each is at its own end. */
export function pairVerdict(overview: Pick<Overview, "links" | "configurations" | "outcome" | "analysis">, a: number, b: number):
  Pick<OverviewLink, "verdict" | "difference" | "noise" | "step" | "better"> & { linked: boolean } {
  const link = overview.links.find((each) => (each.a === a && each.b === b) || (each.a === b && each.b === a));
  if (link) {
    const sign = link.a === a ? 1 : -1;
    return { verdict: link.verdict, difference: link.difference === null || link.difference === undefined ? null : sign * link.difference,
      noise: link.noise, step: link.step, better: link.better, linked: true };
  }
  const [first, second] = [overview.configurations[a]?.score, overview.configurations[b]?.score];
  if (!first || !second) return { verdict: "unknown", difference: null, noise: null, step: null, better: null, linked: false };
  const difference = second.mean - first.mean;
  const higher = overview.analysis ? overview.analysis.higher_is_better !== false : overview.outcome?.higher_is_better !== false;
  const better = difference === 0 ? null : (difference > 0) === higher ? b : a;
  if (first.std === null || first.std === undefined || second.std === null || second.std === undefined) {
    return { verdict: "one_run", difference, noise: null, step: null, better, linked: false };
  }
  const noise = Math.sqrt(first.std ** 2 / first.n + second.std ** 2 / second.n);
  return difference !== 0 && Math.abs(difference) > 2 * noise
    ? { verdict: "better", difference, noise, step: null, better, linked: false }
    : { verdict: "about", difference, noise, step: null, better: null, linked: false };
}

/** A value as a row shows it. */
type Shown = Pick<OverviewValue, "value" | "present">;

/** The settings `a` and `b` differ in, each with its value at `a` and at `b`; first the session file, if theirs differ. */
export function pairDifferences(overview: Pick<Overview, "facts" | "starts" | "configurations">, a: number, b: number,
  names: readonly string[] = settingNames(overview.facts)): { name: string; from: Shown; to: Shown }[] {
  const [left, right] = [overview.configurations[a]!, overview.configurations[b]!];
  const files = startNames(overview);
  const file = left.start === right.start ? [] : [{ name: "session file",
    from: { value: files[left.start], present: true }, to: { value: files[right.start], present: true } }];
  return [...file, ...overview.facts.flatMap((fact, index) => {
    const [from, to] = [fact.values[a]!, fact.values[b]!];
    // By the values themselves, not as written short (0.12341 and 0.12344 differ).
    return sameValue(from, to) ? [] : [{ name: names[index]!, from, to }];
  })];
}

/** Two values alike: both absent, or both there and equal (as JSON: the same numbers, texts, lists and maps). */
function sameValue(one: Shown, other: Shown): boolean {
  if (one.present === false || other.present === false) return one.present === other.present;
  return stable(one.value) === stable(other.value);
}

/** `value` as JSON with its maps' keys in order. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Where the Comparisons page compares `configurations`' runs (as `comparisonSearch` reads its address): their
 * launches and experiments; the outcome the runs are scored by and its mean over the last N, when they are scored by
 * their own tags (scored by an analysis: no tag of theirs is it, so every tag is reported). */
export function comparedRuns(overview: Pick<Overview, "experiments" | "outcome" | "analysis">, configurations: readonly number[]) {
  const runs = overview.experiments.filter((experiment) => configurations.includes(experiment.configuration));
  const outcome = overview.analysis ? null : overview.outcome;
  return {
    mission: [...new Set(runs.map((run) => run.launch))], run: [] as string[], seed_groups: true,
    metric: outcome ? [`${outcome.tag}:${outcome.higher_is_better ? "max" : "min"}`] : [],
    experiment: runs.map((run) => `${run.launch}/${run.name}`),
    ...(outcome?.reading === "mean_last_n" && outcome.last_n ? { last_n: outcome.last_n } : {}),
  };
}

/** Where configuration `index` stands among those scored (the core's rank: ties go to more runs, then the first):
 * `rank` 0 the best (null: no score), and the one to measure it by: the best, or for the best the second. */
export function standing(overview: Pick<Overview, "configurations">, index: number):
  { rank: number | null; other: { at: number; mean: number } | null } {
  const rank = overview.configurations[index]?.rank;
  if (rank === null || rank === undefined) return { rank: null, other: null };
  const wanted = rank === 1 ? 2 : 1;
  const at = overview.configurations.findIndex((each) => each.rank === wanted);
  const mean = at < 0 ? undefined : overview.configurations[at]!.score?.mean;
  return { rank: rank - 1, other: mean === undefined ? null : { at, mean } };
}

/** The link's kind as the legend says it. */
export function linkKindText(kind: string): string {
  return kind === "file" ? "the session file" : kind === "several" ? "several at once" : "one setting";
}

// -- the selected configuration -----------------------------------------------------------------

export interface Difference {
  fact: number;
  name: string;
  address: string;
  written: Pick<OverviewValue, "value" | "present" | "default" | "origin">;
  value: OverviewValue;
}

/** The settings `configuration` changed from its session file as written: each with the file's value and its own. */
export function differences(overview: Pick<Overview, "facts" | "starts" | "configurations">, index: number,
  names: readonly string[] = settingNames(overview.facts)): Difference[] {
  const configuration = overview.configurations[index]!;
  const start = overview.starts[configuration.start]!;
  return configuration.changes.map((fact) => ({
    fact, name: names[fact]!, address: overview.facts[fact]!.address,
    written: start.written[fact]!, value: overview.facts[fact]!.values[index]!,
  }));
}

/** An origin in a word or two (`vary`, `override`, `session file`, ...). */
export function originText(origin: { kind: string } | null | undefined): string {
  if (!origin) return "not known";
  return { session: "session file", include: "included file", launch: "at launch", checkpoint: "checkpoint" }[origin.kind]
    ?? origin.kind;
}

/** How many of the experiments are in each state (`finished`, `running`, `failed`, ...; unknown as `null`). */
export function stateCounts(experiments: readonly Pick<OverviewExperiment, "state">[]): Map<string | null, number> {
  const counts = new Map<string | null, number>();
  for (const experiment of experiments) counts.set(experiment.state ?? null, (counts.get(experiment.state ?? null) ?? 0) + 1);
  return counts;
}

// -- the best so far ----------------------------------------------------------------------------

export interface BestSoFar {
  /** The best configuration's score over the runs of this launch and those before; null: none yet. */
  value: number | null;
  configuration: number | null;
  /** How much better than before this launch (null: no better, or the first). */
  gain: number | null;
}

/** After each launch (in order), the best configuration's score over the finished runs of it and those before. */
export function bestSoFar(overview: Pick<Overview, "launches" | "experiments" | "outcome">): BestSoFar[] {
  const found: BestSoFar[] = [];
  const sums = new Map<number, { total: number; n: number }>();
  let before: number | null = null;
  for (const launch of overview.launches) {
    for (const experiment of overview.experiments) {
      if (experiment.launch !== launch.launch || experiment.value === null || experiment.value === undefined) continue;
      if (experiment.state !== "finished" && experiment.state !== null && experiment.state !== undefined) continue;
      const sum = sums.get(experiment.configuration) ?? { total: 0, n: 0 };
      sums.set(experiment.configuration, { total: sum.total + experiment.value, n: sum.n + 1 });
    }
    let best: { value: number; configuration: number } | null = null;
    for (const [configuration, { total, n }] of sums) {
      const value = total / n;
      if (best === null || isBetter(scoring(overview), value, best.value)) best = { value, configuration };
    }
    const value = best?.value ?? null;
    const gain = value !== null && before !== null && isBetter(scoring(overview), value, before) ? Math.abs(value - before) : null;
    found.push({ value, configuration: best?.configuration ?? null, gain });
    if (value !== null) before = value;
  }
  return found;
}

/** The settings its launch varied, named (`lr × warmup`), those its session files tell apart as the session file;
 * "nothing varied" for none. */
export function variedText(overview: Pick<Overview, "facts">, launch: OverviewLaunch,
  names: readonly string[] = settingNames(overview.facts)): string {
  const own = launch.varied.filter((fact) => overview.facts[fact]?.common !== false).map((fact) => names[fact]!);
  const file = launch.varied.some((fact) => overview.facts[fact]?.common === false) ? ["session file"] : [];
  const varied = [...file, ...own];
  return varied.length ? `varied ${varied.join(" × ")}` : "nothing varied";
}

/** What the configurations are scored by, in short: the metric or the analysis quantity, how one without a
 * score is said (`no score`, `not analysed`), and what each score is over. */
export function scoredBy(overview: Overview): { tag: string; unscored: string; over: (n: number) => string; analysis: boolean } {
  const analysis = overview.analysis;
  if (analysis) {
    const at = analysis.checkpoint === "best" ? "best" : "latest";
    return {
      tag: `${analysis.quantity}${analysis.part ? ` [${analysis.part}]` : ""}`, unscored: "not analysed", analysis: true,
      over: (n) => `over ${n} training run${n === 1 ? "" : "s"}, each at its ${at} checkpoint analysed`,
    };
  }
  if (overview.kind === "analysis") {
    const at = overview.outcome?.reading === "best" ? "best" : "latest";
    return {
      tag: `${overview.outcome?.tag ?? "score"}${overview.outcome_part ? ` [${overview.outcome_part}]` : ""}`, unscored: "not read", analysis: true,
      over: (n) => `over ${n} training run${n === 1 ? "" : "s"} read, each at its ${at} checkpoint analysed`,
    };
  }
  return {
    tag: overview.outcome?.tag ?? "score", unscored: "no score", analysis: false,
    over: (n) => `over ${n} finished run${n === 1 ? "" : "s"}`,
  };
}

/** Launch numbers in short, in order, a run of three or more folded: `#1–3 #5` (a number unknown: `#?`). */
export function launchesText(numbers: readonly (number | undefined)[]): string {
  const known = [...new Set(numbers.filter((number): number is number => number !== undefined))].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let start = 0; start < known.length;) {
    let end = start;
    while (end + 1 < known.length && known[end + 1] === known[end]! + 1) end += 1;
    runs.push(...(end - start >= 2 ? [`#${known[start]}–${known[end]}`] : known.slice(start, end + 1).map((number) => `#${number}`)));
    start = end + 1;
  }
  return [...runs, ...(numbers.length > known.length && numbers.some((number) => number === undefined) ? ["#?"] : [])].join(" ");
}

/** A day stamped `YYYYMMDD` (and a time `HHMM`), in short: `Dec 18` (`Dec 18 17:20`). */
export function stampText(day: string, time?: string): string {
  const date = new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8)));
  const shown = date.toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });
  return time ? `${shown} ${time.slice(0, 2)}:${time.slice(2, 4)}` : shown;
}

/** A checkpoint a value is the path of (the core's `source`), in short: its launch (`#3`, this mission's; another
 * mission's by its name), its run (`sweep/001`), and the iteration (`@30k`) or, a folder named by when it was saved,
 * that (`saved Dec 18 17:20`). `detail` 0 leaves out when it was saved; 2 names the run by its whole experiment
 * (`job_0/sweep/001`). */
export function checkpointText(source: NonNullable<OverviewValue["source"]>, numbers: ReadonlyMap<string, number>,
  detail: 0 | 1 | 2 = 1): string {
  const number = numbers.get(source.launch);
  const launch = number === undefined ? missionNameOf(source.launch) : `#${number}`;
  const run = detail === 2 ? source.experiment : source.experiment.split("/").slice(-2).join("/");
  if (detail === 0) return `${launch} ${run}`;
  const saved = /^(\d{8})_(\d{4})/.exec(source.checkpoint);
  const when = source.iteration !== null ? `@${shortNumber(source.iteration)}`
    : saved ? `saved ${stampText(saved[1]!, saved[2])}` : source.checkpoint;
  return `${launch} ${run} ${when}`;
}

/** How the overview writes a setting's value: `valueText`, a checkpoint's path (one the core told: `source`) by
 * `checkpointText`, in as few words as tell the checkpoints written here apart (`#1 sweep/003`, when it was saved
 * only for two of one run), the same path alike wherever it is written. */
export function valueNames(overview: Pick<Overview, "facts" | "launches">): (value: unknown, present?: boolean) => string {
  const numbers = launchNumbers(overview);
  const sources = new Map<string, NonNullable<OverviewValue["source"]>>();
  for (const fact of overview.facts) {
    for (const each of fact.values) {
      if (each.source && typeof each.value === "string" && !sources.has(each.value)) sources.set(each.value, each.source);
    }
  }
  const paths = [...sources.keys()];
  const details = paths.map((): 0 | 1 | 2 => 0);
  const name = (index: number) => checkpointText(sources.get(paths[index]!)!, numbers, details[index]!);
  for (let round = 0; round < 2; round += 1) {
    const seen = new Map<string, number[]>();
    paths.forEach((_, index) => seen.set(name(index), [...(seen.get(name(index)) ?? []), index]));
    const clashing = [...seen.values()].filter((indices) => indices.length > 1).flat();
    if (!clashing.length) break;
    for (const index of clashing) details[index] = (details[index]! + 1) as 1 | 2;
  }
  const named = new Map(paths.map((path, index) => [path, name(index)]));
  return (value, present = true) => (present && typeof value === "string" && named.get(value)) || valueText(value, present);
}
