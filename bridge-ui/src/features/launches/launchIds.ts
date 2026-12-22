/** What a launch's ID says: a current ID is `<mission name>-<UTC time>-<12 hex digits of its commit>`. */

const LAUNCH_ID = /^(.+)-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-[\da-f]{12}$/;

/** The mission name a launch's ID starts with; an older or custom ID is its own name. */
export function missionNameOf(launch: string): string {
  return launch.match(LAUNCH_ID)?.[1] ?? launch;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

/** When a launch was made, as its ID says, short and in the reader's zone, its day as the reader's calendar has it
 * on `now`: "today 05:57", "yesterday 05:57", its weekday within the week ("Mon 05:57"), else its date ("12-07
 * 05:57"); null for an older or custom ID. */
export function launchedAt(launch: string, now: Date = new Date()): string | null {
  const found = launch.match(LAUNCH_ID);
  if (!found) return null;
  const [year, month, day, hour, minute, second] = found.slice(2).map(Number) as [number, number, number, number, number, number];
  const time = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const two = (value: number) => String(value).padStart(2, "0");
  const clock = `${two(time.getHours())}:${two(time.getMinutes())}`;
  // Days between the two local dates (by their calendar, whatever a day's length).
  const dayOf = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const ago = Math.round((dayOf(now) - dayOf(time)) / DAY_MS);
  if (ago === 0) return `today ${clock}`;
  if (ago === 1) return `yesterday ${clock}`;
  if (ago > 1 && ago < 7) return `${WEEKDAYS[time.getDay()]!} ${clock}`;
  return `${two(time.getMonth() + 1)}-${two(time.getDate())} ${clock}`;
}

/** `time` as launch IDs write it, in UTC: 20261210T143005Z. */
export function utcStamp(time: Date): string {
  return time.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
}

/** A launch's short name: when it was made, as `launchedAt` says it on `now` ("Launch today 05:57", "Launch 12-07
 * 05:57"; "Analysis ..." for one analysing others' checkpoints), else its ID. */
export function launchName(launch: string, analyses: boolean, now: Date = new Date()): string {
  return `${analyses ? "Analysis" : "Launch"} ${launchedAt(launch, now) ?? launch}`;
}

/** An experiment's name without its job, the same for most of a launch's. */
export function experimentName(name: string): string {
  return name.split("/").slice(-2).join("/");
}
