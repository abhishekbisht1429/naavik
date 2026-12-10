/** The analyses a training launch's analysis page offers: one per analysis
 * session file of the repository, and one per analysis its results name
 * that the repository has not (now) as one -- each with the checkpoints it
 * analysed (by pick key) and the launches that did. */

import type { AnalysisResult } from "./analysisResults";
import { pickKey } from "./checkpointGrid";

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
    card.covered.add(pickKey(result.sourceExperiment, result.iteration));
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
