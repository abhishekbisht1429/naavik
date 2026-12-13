/** The analyses a training launch's analysis page offers: one per analysis
 * session file of the repository, and one per analysis its results name
 * that the repository has not (now) as one -- each with the checkpoints it
 * analysed (by pick key) and the launches that did. */

import type { AnalysisResult } from "./analysisResults";
import { checkpointKey } from "./checkpointSelection";

export interface AnalysisCard {
  /** The session file (or, for results that name none, what they are shown as). */
  file: string;
  /** Whether the repository has it now as an analysis session file: only
   * then can a new analysis be made with it. */
  runnable: boolean;
  /** The checkpoints analysed with it, by pick key. */
  covered: Set<string>;
  /** The launches that analysed with it, newest first. */
  launches: string[];
}

/** The cards: those analysed with first (the most recently first), then
 * the others by file. `files`: the repository's analysis session files;
 * `newestFirst`: the analysing launches, newest first. */
export function analysisCards(files: string[], results: AnalysisResult[], newestFirst: string[]): AnalysisCard[] {
  const age = (mission: string) => {
    const index = newestFirst.indexOf(mission);
    return index === -1 ? newestFirst.length : index;
  };
  const runnable = new Set(files);
  const cards = new Map<string, AnalysisCard>(
    files.map((file) => [file, { file, runnable: true, covered: new Set(), launches: [] }]),
  );
  for (const result of results) {
    const card = cards.get(result.file) ?? { file: result.file, runnable: runnable.has(result.file), covered: new Set(), launches: [] };
    cards.set(result.file, card);
    card.covered.add(checkpointKey(result.sourceExperiment, result.iteration));
    if (!card.launches.includes(result.mission)) card.launches.push(result.mission);
  }
  for (const card of cards.values()) card.launches.sort((a, b) => age(a) - age(b));
  const newest = (card: AnalysisCard) => (card.launches.length ? age(card.launches[0]!) : Infinity);
  return [...cards.values()].sort((a, b) => newest(a) - newest(b) || a.file.localeCompare(b.file));
}

/** How many of `picked` an analysis covered. */
export function coveredOf(card: AnalysisCard, picked: Set<string>): number {
  return [...picked].filter((key) => card.covered.has(key)).length;
}

/** Each checkpoint's analyses (session files), by pick key. */
export function analysesAt(cards: AnalysisCard[]): Map<string, string[]> {
  const at = new Map<string, string[]>();
  for (const card of cards) {
    for (const key of card.covered) at.set(key, [...(at.get(key) ?? []), card.file]);
  }
  return at;
}

/** A problem of an analysis's check, said once for every experiment it is about. */
export interface GroupedProblem {
  message: string;
  /** How many experiments it is about (0: the mission as a whole). */
  experiments: number;
}

/** An experiment's problem as compiling words it: `<job>/<recipe>/<number>: <problem>`. */
const EXPERIMENT_PROBLEM = /^[^\s/:]+\/[^\s/:]+\/\d+: (.+)$/s;

/** `messages` with those that differ only by the experiment they are about said once, counting the
 * experiments, in the order first found (one about a single experiment kept as it is, naming it). A
 * message worded otherwise is its own. Only how it is shown: which problems there are is the check's. */
export function groupedProblems(messages: string[]): GroupedProblem[] {
  const groups = new Map<string, GroupedProblem & { first: string }>();
  for (const message of messages) {
    const ofExperiment = message.match(EXPERIMENT_PROBLEM)?.[1];
    const key = ofExperiment ?? message;
    const group = groups.get(key) ?? { message: key, experiments: 0, first: message };
    if (ofExperiment !== undefined) group.experiments += 1;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ message, experiments, first }) =>
    ({ message: experiments === 1 ? first : message, experiments }));
}

/** An analysis launch of the training, as its card says it: what it analysed with and what. */
export interface RanAnalysis {
  mission: string;
  /** The session files its results name (its one session file, before any result). */
  files: string[];
  /** The checkpoints it analysed, by pick key, and the training runs they are of. */
  checkpoints: Set<string>;
  runs: Set<string>;
}

/** The analysis launches `newestFirst`, each with what `results` say it analysed (`oneSessionFile`: a
 * launch's one session file, said before it has results). */
export function ranAnalyses(newestFirst: string[], results: AnalysisResult[], oneSessionFile: (mission: string) => string | null): RanAnalysis[] {
  const ran = new Map<string, RanAnalysis>(newestFirst.map((mission) => [mission, { mission, files: [], checkpoints: new Set(), runs: new Set() }]));
  for (const result of results) {
    const each = ran.get(result.mission);
    if (!each) continue;
    if (!each.files.includes(result.file)) each.files.push(result.file);
    each.checkpoints.add(checkpointKey(result.sourceExperiment, result.iteration));
    each.runs.add(result.sourceExperiment);
  }
  for (const each of ran.values()) {
    const one = oneSessionFile(each.mission);
    if (each.files.length === 0 && one) each.files.push(one);
    each.files.sort();
  }
  return [...ran.values()];
}
