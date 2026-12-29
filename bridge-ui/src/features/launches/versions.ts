/** The versions of a mission file its launches ran (`mission_file_version`: the ID Git gives the file's
 * content), named as people tell them apart: v1, v2, … as the core numbers them. */

export interface LaunchedVersion {
  mission: string;
  created: string | null;
  mission_file_version?: string | null;
  /** That version's number among those its file's launches ran, from the core. */
  version_number?: number | null;
}

export interface VersionLabel {
  /** "v1", "v2", …; "unknown" when the launch's version cannot be known. */
  label: string;
  /** Whether it is the file as it is now; null when either is not known. */
  current: boolean | null;
}

function time(created: string | null): number {
  const parsed = created === null ? Number.NaN : Date.parse(created);
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
}

/** Each launch's version label by its ID, as the core numbers it (`v1` the first launched, whichever launches are
 * listed); `current`: the file's version now (null: not known). */
export function versionLabels(launches: LaunchedVersion[], current: string | null): Map<string, VersionLabel> {
  return new Map(launches.map((launch) => {
    const version = launch.mission_file_version ?? null;
    if (version === null) return [launch.mission, { label: "unknown", current: null }];
    return [launch.mission, { label: `v${launch.version_number ?? "?"}`, current: current === null ? null : version === current }];
  }));
}

/** One version of a mission file its launches ran: its label, how many launches ran it, the first and
 * the newest of them (by ID), and whether it is the file now (null: not known). */
export interface VersionEntry {
  version: string;
  label: string;
  launches: number;
  first: string | null;
  newest: string;
  current: boolean | null;
}

/** Every version `launches` ran, the newest version first; launches whose version is not known left out. */
export function versionHistory(launches: LaunchedVersion[], current: string | null): VersionEntry[] {
  const labels = versionLabels(launches, current);
  const newestFirst = [...launches].sort((a, b) => time(b.created) - time(a.created) || b.mission.localeCompare(a.mission));
  const entries = new Map<string, VersionEntry>();
  for (const launch of newestFirst) {
    const version = launch.mission_file_version ?? null;
    if (version === null) continue;
    const found = entries.get(version);
    // Walking newest first: the last one seen of a version is its first launch.
    if (found) entries.set(version, { ...found, launches: found.launches + 1, first: launch.created });
    else entries.set(version, { version, label: labels.get(launch.mission)!.label, launches: 1, first: launch.created,
      newest: launch.mission, current: current === null ? null : version === current });
  }
  return [...entries.values()].sort((a, b) => Number(b.label.slice(1)) - Number(a.label.slice(1)));
}

/** The file now, said by its version: "v3" when a launch ran it; else that it is not launched yet, and
 * which launched version it was edited after; null when its version is not known. */
export function currentVersionText(launches: LaunchedVersion[], current: string | null): string | null {
  if (current === null) return null;
  const history = versionHistory(launches, current);
  const now = history.find((entry) => entry.current);
  if (now) return now.label;
  const newest = [...launches].sort((a, b) => time(b.created) - time(a.created))
    .find((launch) => launch.mission_file_version);
  const after = newest ? history.find((entry) => entry.version === newest.mission_file_version) : undefined;
  return after ? `not launched yet (edited since ${after.label})` : "not launched yet";
}
