/** A training mission's analyses, placed on its checkpoint grid: each
 * analysis session of the comparison summary of the missions analysing it
 * (`/missions?analysing=`) at the checkpoint it analysed (its record's
 * `source`: experiment and iteration). An analysis is its session file;
 * when its sessions differ in their own settings (a recipe varying them),
 * one combination of those is shown at a time. Analysed again by a newer
 * mission, a checkpoint shows the newest result and says how many there are. */

import type { Model } from "../../api/models";
import { valueText } from "../../ui/format";
import { type SessionRow, sessionValue, type Summary } from "../comparisons/tables";
import { pickKey } from "./checkpointPicks";

/** How the summary names a source's settings (`reporting/summary.py`). */
const SOURCE_PREFIX = "source ";

/** The analysis of a session when neither it nor its launch says which
 * session file it ran (launched before experiments recorded it, and its
 * mission file cannot be read): its launch's own entry, never another's. */
export function notRecorded(mission: string): string {
  return `${mission}: session file not recorded`;
}

export interface AnalysisResult {
  /** The analysis mission and its experiment (the session's task). */
  mission: string;
  experiment: string;
  row: SessionRow;
  /** The checkpoint analysed: the training experiment and its iteration. */
  sourceExperiment: string;
  iteration: number;
  file: string;
  /** Its own settings that differ from its analysis's other sessions, as
   * `name=value, ...`; "" when none differ. */
  settings: string;
}

export interface PlacedResults {
  results: AnalysisResult[];
  /** Sessions that could not be placed, and why. */
  notes: string[];
}

function missionOf(row: SessionRow, sources: Model<"MissionSourceView">[]): string | null {
  const dir = row.record.session_dir;
  return sources.find((source) => dir === source.path || dir.startsWith(`${source.path}/`))?.mission ?? null;
}

/** The sessions of `summary` that analysed checkpoints of `trainingMission`.
 * A session's analysis is the session file its record names, else the one
 * every experiment of its launch ran (`oneSessionFile`: by launch, the
 * missions' `one_session_file`), else `notRecorded`. */
export function placeResults(
  summary: Summary,
  trainingMission: string,
  oneSessionFile: (mission: string) => string | null = () => null,
): PlacedResults {
  const notes: string[] = [];
  const found: Omit<AnalysisResult, "settings">[] = [];
  for (const row of summary.sessions) {
    const source = row.record.source;
    if (!source || source.mission !== trainingMission) continue;          // another mission's analysis
    const { experiment, iteration } = source;
    const mission = missionOf(row, summary.sources);
    if (typeof experiment !== "string" || typeof iteration !== "number" || !Number.isFinite(iteration)) {
      notes.push(`${row.session_id}: its record does not say which checkpoint it analysed`);
    } else if (mission === null || row.record.task === null) {
      notes.push(`${row.session_id}: not known as an experiment of an analysis mission`);
    } else {
      found.push({ mission, experiment: row.record.task, row, sourceExperiment: experiment, iteration,
                   file: row.record.config_file ?? oneSessionFile(mission) ?? notRecorded(mission) });
    }
  }
  // An analysis's own settings: the non-source columns its sessions differ in.
  const own = summary.columns.map((column) => column.name).filter((name) => !name.startsWith(SOURCE_PREFIX));
  const results = found.map((result) => {
    const siblings = found.filter((other) => other.file === result.file);
    const differing = own.filter((name) => new Set(siblings.map((other) => valueText(other.row.hyperparameters[name]))).size > 1);
    const settings = differing.map((name) => `${name}=${valueText(result.row.hyperparameters[name])}`).join(", ");
    return { ...result, settings };
  });
  return { results, notes };
}

/** The analyses (session files) found, in order. */
export function analysisFiles(results: AnalysisResult[]): string[] {
  return [...new Set(results.map((result) => result.file))].sort();
}

/** The combinations of its own settings an analysis was run with. */
export function settingChoices(results: AnalysisResult[], file: string): string[] {
  return [...new Set(results.filter((result) => result.file === file).map((result) => result.settings))].sort();
}

export interface ResultCell {
  result: AnalysisResult;
  /** Undefined when no metric is selected; null when the selected value is missing. */
  value: number | null | undefined;
  /** How many results the checkpoint has for this analysis (the newest shown). */
  count: number;
  /** The best value of the grid (by the metric's direction). */
  best: boolean;
}

/** One analysis's results by pick key (`iteration@experiment`): its value of
 * `tag`'s `field`, from the newest mission (`newestFirst`: mission ids). */
export function resultCells(
  results: AnalysisResult[],
  choice: { file: string; settings: string; tag: string | null; field: string; direction: string | null },
  newestFirst: string[],
): Map<string, ResultCell> {
  const age = (mission: string) => {
    const index = newestFirst.indexOf(mission);
    return index === -1 ? newestFirst.length : index;
  };
  const chosen = results
    .filter((result) => result.file === choice.file && result.settings === choice.settings)
    .sort((a, b) => age(a.mission) - age(b.mission));
  const cells = new Map<string, ResultCell>();
  for (const result of chosen) {
    const key = pickKey(result.sourceExperiment, result.iteration);
    const taken = cells.get(key);
    if (taken) taken.count += 1;
    else {
      const value = choice.tag === null ? undefined : sessionValue(result.row, choice.tag, choice.field);
      cells.set(key, { result, value, count: 1, best: false });
    }
  }
  const values = [...cells.values()].map((cell) => cell.value).filter((value): value is number => typeof value === "number");
  if (choice.direction !== null && values.length > 1) {
    const best = choice.direction === "max" ? Math.max(...values) : Math.min(...values);
    for (const cell of cells.values()) cell.best = cell.value === best;
  }
  return cells;
}
