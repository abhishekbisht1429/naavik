/** A launch's attempts as its receipt records them: attempt 1 is the launch itself, each later one a
 * `resume` (a retry is one) or an extension of some of its experiments. */

import type { Model } from "../../api/models";

export type LaunchAttempt = Model<"LaunchAttempt">;
type Launch = Pick<Model<"Mission">, "created" | "attempts">;

/** Its attempts, the launch itself counted. */
export function attemptCount(launch: Launch): number {
  return launch.attempts.length + 1;
}

/** When its latest later attempt was made; null when it has none (or none says when). */
export function lastResumed(launch: Launch): string | null {
  return latest(launch.attempts.map((attempt) => attempt.created ?? null));
}

/** When it last started anything: its latest attempt, else the launch itself. */
export function lastStarted(launch: Launch): string | null {
  return latest([launch.created, ...launch.attempts.map((attempt) => attempt.created ?? null)]);
}

function latest(times: (string | null | undefined)[]): string | null {
  let found: string | null = null;
  for (const time of times) {
    if (time && (found === null || Date.parse(time) > Date.parse(found))) found = time;
  }
  return found;
}

/** Launches by the time of their last attempt, newest first; then by when they were launched. */
export function byLastAttempt(a: Launch, b: Launch): number {
  const time = (value: string | null | undefined) => (value ? Date.parse(value) : -Infinity);
  return time(lastStarted(b)) - time(lastStarted(a)) || time(b.created) - time(a.created);
}

/** How its submission went, in plain words. */
export function attemptOutcome(attempt: LaunchAttempt): string {
  switch (attempt.status) {
    case "submitted":
      return "submitted";
    case "submitting":
      return "being submitted";
    case "failed":
      return "not submitted";
    case "needs reconciliation":
      return "may have been submitted: check its host";
    default:
      return attempt.status;
  }
}

/** What it did, in a word: resumed, or extended (with what). */
export function attemptKind(attempt: LaunchAttempt): string {
  return attempt.kind === "extend" ? `extended with ${attempt.overrides.join(" ")}` : "resumed";
}

/** Where one experiment of it started from. */
export function startedFrom(experiment: Model<"AttemptExperiment">): string {
  if (!experiment.checkpoint) return "from its config";
  return experiment.iteration != null ? `from its checkpoint at iteration ${experiment.iteration}` : "from its checkpoint";
}

/** What its jobs asked for, one line per group that asked for anything ("" when none did). */
export function resourcesText(attempt: LaunchAttempt): string[] {
  const groups = Object.entries(attempt.resources);
  return groups.flatMap(([group, asked]) => {
    const parts = [
      asked.walltime && `walltime ${asked.walltime}`,
      asked.cpus != null && `${asked.cpus} CPUs`,
      asked.memory && `${asked.memory} memory`,
      asked.max_parallel != null && `at most ${asked.max_parallel} at once`,
    ].filter(Boolean);
    if (!parts.length) return [];
    return [`${groups.length > 1 ? `${group}: ` : ""}${parts.join(", ")}`];
  });
}
