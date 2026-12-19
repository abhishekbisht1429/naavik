/** Which missions the list shows, kept in the page's address
 * (`/missions?name=sweep&since=7d&live=1`), so a view can be bookmarked. */

export interface LaunchFilters {
  /** Missions whose id contains this. */
  name?: string;
  /** Launched within this age: 1h, 12h, 7d, ... */
  since?: string;
  /** Ask each host's queue what its missions are doing now. */
  live?: boolean;
  /** Only missions still queued or running. */
  active?: boolean;
  /** Also the missions found on every host, not only those launched here. */
  all_hosts?: boolean;
}

export const AGES = ["1h", "12h", "1d", "7d", "30d"];

function flag(value: unknown): boolean | undefined {
  return value === true || value === "1" || value === 1 || value === "true" ? true : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The filters an address's search holds; anything else in it is dropped. */
export function launchFilters(search: Record<string, unknown>): LaunchFilters {
  const filters: LaunchFilters = {};
  const name = text(search.name);
  const since = text(search.since);
  if (name) filters.name = name;
  if (since && AGES.includes(since)) filters.since = since;
  for (const key of ["live", "active", "all_hosts"] as const) if (flag(search[key])) filters[key] = true;
  return filters;
}
