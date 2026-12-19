/** What a launch's ID says: a current ID is `<mission name>-<UTC time>-<12 hex digits of its commit>`. */

const LAUNCH_ID = /^(.+)-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-[\da-f]{12}$/;

/** The mission name a launch's ID starts with; an older or custom ID is its own name. */
export function missionNameOf(launch: string): string {
  return launch.match(LAUNCH_ID)?.[1] ?? launch;
}

/** When a launch was made, as its ID says, short and in the reader's zone: "12-07 05:57"; null for an older or
 * custom ID. */
export function launchedAt(launch: string): string | null {
  const found = launch.match(LAUNCH_ID);
  if (!found) return null;
  const [year, month, day, hour, minute, second] = found.slice(2).map(Number) as [number, number, number, number, number, number];
  const time = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
}

/** `time` as launch IDs write it, in UTC: 20261210T143005Z. */
export function utcStamp(time: Date): string {
  return time.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
}

/** A launch's short name: when it was made ("Launch 12-07 05:57"; "Analysis ..." for one analysing others'
 * checkpoints), else its ID. */
export function launchName(launch: string, analyses: boolean): string {
  return `${analyses ? "Analysis" : "Launch"} ${launchedAt(launch) ?? launch}`;
}

/** An experiment's name without its job, the same for most of a launch's. */
export function experimentName(name: string): string {
  return name.split("/").slice(-2).join("/");
}
