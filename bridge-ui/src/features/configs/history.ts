/**
 * A config history as the History drawer lists it: newest first, a burst of
 * changes (auto-saves of one page, minutes apart) folded into one row.
 */

import type { Model } from "../../api/models";

export type ConfigVersion = Model<"ConfigVersionView">;

/** Versions further apart than this start another burst. */
export const BURST_GAP_MS = 5 * 60 * 1000;

/** What a version is, by who recorded it: edits fold into bursts; the rest stand alone. */
const STANDING_ALONE = new Set(["undo", "redo", "restore", "outside change", "first recorded"]);

/** One row of the drawer: a version, or a burst of them (newest first). */
export interface HistoryRow {
  versions: ConfigVersion[];
}

/** `versions` (newest first) in rows: consecutive versions of one origin that edits, each within
 * `BURST_GAP_MS` of the next, are one row. */
export function historyRows(versions: ConfigVersion[], gap = BURST_GAP_MS): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const version of versions) {
    const last = rows.at(-1)?.versions;
    const previous = last?.at(-1);
    const joins = previous !== undefined && previous.origin === version.origin && !STANDING_ALONE.has(version.origin)
      && Date.parse(previous.time) - Date.parse(version.time) <= gap;
    if (joins) last!.push(version);
    else rows.push({ versions: [version] });
  }
  return rows;
}

/** How a version's origin is coloured. */
export function originColour(origin: string): string {
  if (origin === "outside change") return "orange";
  if (origin === "undo" || origin === "redo") return "grape";
  if (origin === "restore") return "teal";
  if (origin === "first recorded") return "gray";
  return "blue";
}
