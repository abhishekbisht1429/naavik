/** A mission's jobs grouped by the host each runs on: one launch per host. Every job runs on the launch
 * host unless it is given another; a host the hosts file does not list is not used. */

export interface HostGroup {
  /** The host (null: the default host). */
  host: string | null;
  /** Its jobs, in the mission file's order. */
  jobs: string[];
}

/** The hosts `jobs` run on, the launch host's group first, then the others in the order their first job
 * comes; `jobHosts`: a host per job (job -> host), taken only when `listed` has it. A job given the launch
 * host is in its group. */
export function hostGroups(jobs: string[], host: string | null, jobHosts: Record<string, string>, listed: string[]): HostGroup[] {
  const groups = new Map<string | null, string[]>([[host, []]]);
  for (const job of jobs) {
    const picked = jobHosts[job];
    const on = picked !== undefined && listed.includes(picked) ? picked : host;
    groups.set(on, [...(groups.get(on) ?? []), job]);
  }
  return [...groups].filter(([, found]) => found.length > 0).map(([on, found]) => ({ host: on, jobs: found }));
}

/** `group`'s host as said: its name, or "the default host". */
export function hostName(host: string | null): string {
  return host ?? "the default host";
}

/** What `groups` launch, in a sentence: "One launch on cluster." or "2 launches: train on cluster; eval on
 * workstation." */
export function groupsText(groups: HostGroup[]): string {
  if (groups.length <= 1) return `One launch on ${hostName(groups[0]?.host ?? null)}.`;
  return `${groups.length} launches: ${groups.map((group) => `${group.jobs.join(", ")} on ${hostName(group.host)}`).join("; ")}.`;
}
