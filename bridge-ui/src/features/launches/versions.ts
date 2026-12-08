/** The versions of a mission file its launches ran (`mission_file_version`: the ID Git gives the file's
 * content), named as people tell them apart: v1, v2, … in the order each was first launched. */

export interface LaunchedVersion {
  mission: string;
  created: string | null;
  mission_file_version?: string | null;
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

/** Each launch's version label by its ID; `current`: the file's version now (null: not known). Launches
 * whose time is not known count as launched last. */
export function versionLabels(launches: LaunchedVersion[], current: string | null): Map<string, VersionLabel> {
  const numbers = new Map<string, number>();
  const oldestFirst = [...launches].sort((a, b) => time(a.created) - time(b.created) || a.mission.localeCompare(b.mission));
  for (const launch of oldestFirst) {
    const version = launch.mission_file_version ?? null;
    if (version !== null && !numbers.has(version)) numbers.set(version, numbers.size + 1);
  }
  return new Map(launches.map((launch) => {
    const version = launch.mission_file_version ?? null;
    if (version === null) return [launch.mission, { label: "unknown", current: null }];
    return [launch.mission, { label: `v${numbers.get(version)}`, current: current === null ? null : version === current }];
  }));
}
