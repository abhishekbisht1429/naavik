/** A score on its row of a tree of runs: a bar (the longer the higher), the number, and the best one said to be. */

import { scoreColour } from "../comparisons/overview/overview";
import type { RunScores } from "./runScores";

/** How wide its column is, its bar in it, and where the number starts after it (px). */
export const SCORE_COLUMN = 158;
const BAR = 58;
const BAR_HEIGHT = 7;
const NUMBER_AT = BAR + 9;
const NUMBER_SIZE = 11;
/** About how wide a digit is. */
const DIGIT = 6.8;

/** The score of `runs` (one: a run's row; more: a closed branch's, that of its best run) at (`x`, `y`). */
export function ScoreMark({ scores, runs, x, y }: { scores: RunScores; runs: readonly string[]; x: number; y: number }) {
  const run = scores.bestOf(runs);
  if (run === null) {
    const why = runs.every((each) => scores.without(each) === "not here") ? "not here" : "no score";
    return (
      <text className="tree-score-none" x={x} y={y + 4} fontSize={NUMBER_SIZE} aria-hidden="true">
        <title>{why === "not here" ? "Its metrics are on the machine it ran on: fetch them to read its score" : "It has written nothing to score it by"}</title>
        {why}
      </text>
    );
  }
  const { value, soFar } = scores.of.get(run)!;
  const [least, most] = [Math.min(scores.worst, scores.best), Math.max(scores.worst, scores.best)];
  const along = most === least ? 1 : (value - least) / (most - least);
  const best = runs.includes(scores.bestRun ?? "");
  const said = scores.format(value);
  return (
    <g className="tree-score" data-best={best || undefined} aria-hidden="true">
      <title>{`${runs.length > 1 ? `the best of its ${runs.length} runs, ${run}: ` : ""}${said}${soFar ? " so far" : ""} (${scores.said})`}</title>
      <rect className="tree-score-track" x={x} y={y - BAR_HEIGHT / 2} width={BAR} height={BAR_HEIGHT} rx={BAR_HEIGHT / 2} />
      <rect x={x} y={y - BAR_HEIGHT / 2} width={Math.max(BAR_HEIGHT, BAR * along)} height={BAR_HEIGHT} rx={BAR_HEIGHT / 2}
        fill={scoreColour(value, scores.worst, scores.best)} opacity={soFar ? 0.65 : 1} />
      <text className="tree-score-number" x={x + NUMBER_AT} y={y + 4} fontSize={NUMBER_SIZE}>{said}</text>
      {best && <text className="tree-score-best" x={x + NUMBER_AT + said.length * DIGIT + 7} y={y + 4} fontSize={NUMBER_SIZE}>★ best</text>}
    </g>
  );
}

/** What a row's score is in words, for its name read aloud (none: ""). */
export function scoreSaid(scores: RunScores, runs: readonly string[]): string {
  const run = scores.bestOf(runs);
  if (run === null) return "";
  const { value, soFar } = scores.of.get(run)!;
  return `${runs.length > 1 ? "best score" : "score"} ${scores.format(value)}${soFar ? " so far" : ""}${runs.length === 1 && run === scores.bestRun ? ", the best" : ""}`;
}
