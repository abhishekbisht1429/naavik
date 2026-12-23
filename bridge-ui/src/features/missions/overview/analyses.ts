/** The analyses of a mission's checkpoints on its overview: the analysis
 * mission files that read them, what may be asked of each (a quantity with a
 * combination of their own settings: an entry), each configuration's values
 * along training, and the outcome from analyses the page is scored by. */

import { entryShort } from "./analysisNames";
import { type AnalysisAsked, askedSettings, type Difference, fileShort, type Overview, originText, scoreFormat } from "./overview";

export type { AnalysisAsked };

export type AnalysisEntry = Overview["analysis_entries"][number];
export type AnalysedAlong = Overview["analysed"][number];

/** Whether a higher `quantity` is better, as its name suggests (losses, errors: lower). */
export function higherIsBetter(quantity: string): boolean {
  return !/loss|err|perplexity|distance|norm/i.test(quantity);
}

/** `entry` asked: its first field, at the latest checkpoint, the way its name suggests is better. */
export function askingEntry(entry: AnalysisEntry, before?: AnalysisAsked): AnalysisAsked {
  const same = before && before.quantity === entry.quantity && before.file === entry.file;
  return {
    file: entry.file ?? null, quantity: entry.quantity, settings: askedSettings(entry.settings),
    part: same ? before.part ?? null : null,
    field: same && before.field && entry.fields.includes(before.field) ? before.field : null,
    checkpoint: before?.checkpoint ?? "latest",
    higherIsBetter: same ? before.higherIsBetter : higherIsBetter(entry.quantity),
  };
}

/** A setting's short name: its last part (`probe.depth` -> `depth`). */
export function settingShort(name: string): string {
  return name.split(/[.:]/).pop() || name;
}

/** An entry's own settings in short (`depth 1, width 64`); none: `as written`. */
export function ownText(settings: Record<string, unknown>): string {
  const named = Object.entries(settings);
  if (!named.length) return "as written";
  return named.map(([name, value]) => `${settingShort(name)} ${typeof value === "string" ? value : JSON.stringify(value)}`).join(", ");
}

/** An entry in short: `probe.yaml · depth 1`. */
export function entryText(entry: Pick<AnalysisEntry, "file" | "settings">): string {
  const own = ownText(entry.settings);
  return `${fileShort(entry.file ?? "an analysis")}${own === "as written" ? "" : ` · ${own}`}`;
}

/** The analysis outcome the page is scored by, in short (null: by its runs' own). */
export function analysisOutcomeText(overview: Overview): string | null {
  const asked = overview.analysis;
  if (!asked) return null;
  const entry = overview.analysis_entries[asked.entry];
  const field = asked.field ?? entry?.fields[0] ?? "mean";
  return [
    `${asked.quantity}${asked.part ? ` [${asked.part}]` : ""}`, entry ? entryShort(overview, entry) : entryText(asked), field,
    asked.checkpoint === "best" ? "best checkpoint" : "latest checkpoint",
    asked.higher_is_better ? "higher is better" : "lower is better",
  ].join(" · ");
}

/** The entries `entry`'s quantity shows (`analysed`: the quantity its mission shows), by configuration. */
export function analysedOf(overview: Overview, configuration: number): AnalysedAlong[] {
  return overview.analysed.filter((item) => item.configuration === configuration);
}

/** A configuration's value of an entry: at its latest checkpoint analysed, or its best. */
export function valueAt(item: AnalysedAlong, checkpoint: "latest" | "best", higher: boolean): { value: number; iteration: number } | null {
  if (!item.points.length) return null;
  const pick = checkpoint === "latest" ? item.points[item.points.length - 1]!
    : item.points.reduce((best, point) => ((higher ? point.value.mean > best.value.mean : point.value.mean < best.value.mean) ? point : best));
  return { value: pick.value.mean, iteration: pick.iteration };
}

/** The entry the analyses' views show: the one asked, else the first with any configuration analysed. */
export function shownEntry(overview: Overview): number | null {
  if (overview.analysis) return overview.analysis.entry;
  const first = overview.analysed[0];
  return first ? first.entry : null;
}

/** A step along training in short: `20k`, `1.5k`, `800`. */
export function stepText(iteration: number): string {
  if (Math.abs(iteration) < 1000) return String(iteration);
  const thousands = iteration / 1000;
  return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}k`;
}

/** The checkpoints a configuration's analyses span: `10k–40k`, or one. */
export function spanText(item: AnalysedAlong): string {
  return iterationSpan(item.points.map((point) => point.iteration));
}

/** Iterations in short: from the first to the last (`10k–40k`), or `at 20k`; none: nothing. */
export function iterationSpan(iterations: readonly number[]): string {
  if (!iterations.length) return "";
  const [first, last] = [Math.min(...iterations), Math.max(...iterations)];
  return first === last ? `at ${stepText(first)}` : `${stepText(first)}–${stepText(last)}`;
}

/** Each analysis mission's launches numbered within it (`#1` its first), by launch. */
export function analysisLaunchNumbers(overview: Overview): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const mission of overview.analyses) mission.launches.forEach((launch, index) => numbers.set(launch, index + 1));
  return numbers;
}

/** What an analysis mission's launches read: `#1 reads #2 · #2 reads #3` (`only`: of those launches). */
export function readsText(mission: Overview["analyses"][number], launchNumbers: ReadonlyMap<string, number>,
  only?: readonly string[]): string {
  return mission.launches.flatMap((launch, index) => {
    if (only && !only.includes(launch)) return [];
    const reads = (mission.reads[launch] ?? []).map((read) => launchNumbers.get(read) ?? Infinity)
      .sort((a, b) => a - b).map((number) => `#${Number.isFinite(number) ? number : "?"}`);
    return [`#${index + 1} reads ${reads.join(", ")}`];
  }).join(" · ");
}

/** A dot per configuration both scored by its runs' own outcome and analysed by `entry`: (training, analysis). */
export interface Paired {
  configuration: number;
  training: number;
  analysis: number;
}

export function trainingVsAnalysis(overview: Overview, entry: number, checkpoint: "latest" | "best", higher: boolean): Paired[] {
  return overview.analysed.flatMap((item) => {
    if (item.entry !== entry) return [];
    const training = overview.training_scores[item.configuration];
    const found = valueAt(item, checkpoint, higher);
    return training && found ? [{ configuration: item.configuration, training: training.mean, analysis: found.value }] : [];
  });
}

/** The best by the analysis among `paired`, and where its runs' own outcome ranks it (1: best there too). */
export function bestByAnalysis(paired: readonly Paired[], analysisHigher: boolean, trainingHigher: boolean):
  { configuration: number; rank: number } | null {
  if (!paired.length) return null;
  const best = paired.reduce((top, item) => ((analysisHigher ? item.analysis > top.analysis : item.analysis < top.analysis) ? item : top));
  const rank = 1 + paired.filter((item) => (trainingHigher ? item.training > best.training : item.training < best.training)).length;
  return { configuration: best.configuration, rank };
}

/** `1st`, `2nd`, `3rd`, `4th` ... */
export function ordinal(rank: number): string {
  const tens = rank % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][rank % 10] ?? "th";
  return `${rank}${suffix}`;
}

/** The format for an entry's values over every configuration analysed by it. */
export function analysedFormat(overview: Overview, entry: number): (value: number) => string {
  return scoreFormat(overview.analysed.flatMap((item) => (item.entry === entry ? item.points.map((point) => point.value.mean) : [])));
}

// -- an analysis mission's own page ---------------------------------------------------------------------

/** What each of an analysis mission's launches read: `batch.yaml #1, #2` (the training's file, its launches'
 * numbers there), by launch. */
export function launchReads(overview: Overview): Map<string, string> {
  const trained = new Map(overview.trained.map((item) => [item.launch, item]));
  const read = new Map<string, Set<string>>();
  for (const experiment of overview.experiments) {
    if (!experiment.source) continue;
    read.set(experiment.launch, (read.get(experiment.launch) ?? new Set()).add(experiment.source.launch));
  }
  const said = new Map<string, string>();
  for (const [launch, launches] of read) {
    const byFile = new Map<string, number[]>();
    for (const each of launches) {
      const item = trained.get(each);
      const file = fileShort(item?.file ?? "a training");
      byFile.set(file, [...(byFile.get(file) ?? []), item?.number ?? 0]);
    }
    said.set(launch, [...byFile].map(([file, numbers]) => `${file} ${numbers.sort((a, b) => a - b).map((number) => `#${number || "?"}`).join(", ")}`).join(" · "));
  }
  return said;
}

/** A configuration's values along training: at each checkpoint, the mean of its analysis experiments' values. */
export function alongCheckpoints(overview: Overview, configuration: number): { iteration: number; mean: number; n: number }[] {
  const at = new Map<number, number[]>();
  for (const experiment of overview.experiments) {
    if (experiment.configuration !== configuration || experiment.value === null || experiment.value === undefined) continue;
    const iteration = experiment.source?.iteration ?? experiment.last_step;
    if (iteration === null || iteration === undefined) continue;
    at.set(iteration, [...(at.get(iteration) ?? []), experiment.value]);
  }
  return [...at].sort(([a], [b]) => a - b)
    .map(([iteration, values]) => ({ iteration, mean: values.reduce((sum, value) => sum + value, 0) / values.length, n: values.length }));
}

/** Names in short: `probe/000–003, 006` (three or more consecutive numbers as a range). */
export function namesText(names: readonly string[]): string {
  const parsed = names.map((name) => {
    const match = /^(.*\/)(\d+)$/.exec(name);
    return match ? { stem: match[1]!, number: Number(match[2]), width: match[2]!.length } : { stem: name, number: NaN, width: 0 };
  });
  const byStem = new Map<string, { number: number; width: number }[]>();
  for (const item of parsed) byStem.set(item.stem, [...(byStem.get(item.stem) ?? []), item]);
  return [...byStem].map(([stem, items]) => {
    if (items.some((item) => Number.isNaN(item.number))) return stem;
    const sorted = [...new Set(items.map((item) => item.number))].sort((a, b) => a - b);
    const width = items[0]!.width;
    const pad = (number: number) => String(number).padStart(width, "0");
    const runs: string[] = [];
    for (let index = 0; index < sorted.length;) {
      let end = index;
      while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end += 1;
      // Three or more in a row as a range; two as two (`002, 003`), as one reads them.
      runs.push(end > index + 1 ? `${pad(sorted[index]!)}–${pad(sorted[end]!)}`
        : end === index + 1 ? `${pad(sorted[index]!)}, ${pad(sorted[end]!)}` : pad(sorted[index]!));
      index = end + 1;
    }
    return `${stem}${runs.join(", ")}`;
  }).join(" · ");
}

/** Where an analysis configuration's changed setting came from, with the launches it was made in: a source setting
 * in the training launches its runs read (`vary in batch #1, #3`), one of its own in the analysis mission's
 * launches (`vary in probes #2`); as its file has it, that file (`probe.yaml`). */
export function provenanceText(overview: Overview, index: number, difference: Difference,
  launchNumbers: ReadonlyMap<string, number>, file: string): string {
  const origin = difference.value.origin;
  if (origin?.kind === "session" || origin?.kind === "include") return origin.file ? fileShort(origin.file) : originText(origin);
  const stem = (path: string) => fileShort(path).replace(/\.ya?ml$/, "");
  const configuration = overview.configurations[index]!;
  const numbers = (found: number[]) => [...new Set(found)].sort((a, b) => a - b).map((number) => `#${number}`).join(", ");
  if (overview.facts[difference.fact]?.source) {
    const read = new Set(overview.experiments.flatMap((experiment) =>
      (experiment.configuration === index && experiment.source ? [experiment.source.launch] : [])));
    const trained = overview.trained.filter((item) => read.has(item.launch));
    const files = [...new Set(trained.flatMap((item) => (item.file ? [stem(item.file)] : [])))];
    return trained.length ? `${originText(origin)} in ${files.join(", ") || "the training"} ${numbers(trained.map((item) => item.number))}` : originText(origin);
  }
  const own = configuration.launches.flatMap((launch) => (launchNumbers.has(launch) ? [launchNumbers.get(launch)!] : []));
  return own.length ? `${originText(origin)} in ${stem(file)} ${numbers(own)}` : originText(origin);
}

/** The results pages of `file`'s analyses (`mission`, as the overview lists it) of `trained` (training launches),
 * by `launches` (analysis launches; none: all of them): one per training launch read, with its analysis launches. */
export function resultsPages(mission: Overview["analyses"][number], trained: readonly string[], launches: readonly string[] = mission.launches) {
  const asked = new Set(trained);
  const pages = new Map<string, string[]>();
  for (const launch of launches) {
    for (const training of mission.reads[launch] ?? []) {
      if (asked.has(training)) pages.set(training, [...(pages.get(training) ?? []), launch]);
    }
  }
  return [...pages].map(([training, by]) => ({ training, launches: by }));
}
