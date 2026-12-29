/** A training mission's analyses, placed at its checkpoints: each analysis session of the comparison summary of the
 * missions analysing it (`/missions?analysing=`) at the checkpoint it analysed (its record's `source`: experiment and
 * iteration). An analysis is its session file. */

import type { Model } from "../../api/models";
import type { SessionRow, Summary } from "../comparisons/tables";

/** The analysis of a session when neither it nor its launch says which
 * session file it ran (launched before experiments recorded it, and its
 * mission file cannot be read): its launch's own entry, never another's. */
export function notRecorded(mission: string): string {
  return `${mission}: session file not recorded`;
}

/** Whether a launch's own page shows its results: an analysis launch's does (each of its experiments analyses a
 * checkpoint); one that trains too, or whose receipt does not say what it runs, has them on the results page. */
export const showsItsResults = (launch: { kind?: string | null } | undefined) => launch?.kind === "analysis";

export interface AnalysisResult {
  /** The analysis mission and its experiment (the session's task). */
  mission: string;
  experiment: string;
  row: SessionRow;
  /** The checkpoint analysed: the training experiment and its iteration. */
  sourceExperiment: string;
  iteration: number;
  file: string;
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
  const results: AnalysisResult[] = [];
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
      results.push({ mission, experiment: row.record.task, row, sourceExperiment: experiment, iteration,
                   file: row.record.config_file ?? oneSessionFile(mission) ?? notRecorded(mission) });
    }
  }
  return { results, notes };
}
