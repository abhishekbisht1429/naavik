/** What a launch's ID says: a current ID is `<mission name>-<UTC time>-<12 hex digits of its commit>`. */

const LAUNCH_ID = /^(.+)-\d{8}T\d{6}Z-[\da-f]{12}$/;

/** The mission name a launch's ID starts with; an older or custom ID is its own name. */
export function missionNameOf(launch: string): string {
  return launch.match(LAUNCH_ID)?.[1] ?? launch;
}

/** `time` as launch IDs write it, in UTC: 20261210T143005Z. */
export function utcStamp(time: Date): string {
  return time.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
}
