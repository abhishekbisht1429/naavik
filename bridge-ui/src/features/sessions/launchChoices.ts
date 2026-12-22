/** What a session is launched with (the launch request's, less the edit),
 * and the choices kept for the next launch, in this browser, per
 * repository. A note describes one launch: never kept. */

export interface LaunchChoices {
  host: string | null;
  gpus: number | null;
  walltime: string | null;
  code_from: "commit" | "working_tree" | null;
  fresh_env: boolean;
}

/** The launch choices kept for the next launch: those a launch is asked
 * with, and the engine options chosen (option -> value, as `--option=value`
 * passes it). */
export interface KeptLaunchChoices extends LaunchChoices {
  engine: Record<string, number>;
}

/** Nothing chosen: each as the project or the host says. */
export const NO_CHOICES: KeptLaunchChoices = { host: null, gpus: null, walltime: null, code_from: null, fresh_env: false, engine: {} };

const keyOf = (repository: string) => `naavik.launchChoices.v1:${repository}`;
const missionKey = (repository: string, mission: string) => `naavik.missionLaunchChoices.v1:${JSON.stringify([repository, mission])}`;

export type MissionLaunchChoices = Pick<LaunchChoices, "host" | "code_from"> & {
  /** A host per job that does not run on `host` (job -> host); none: every job on `host`. */
  job_hosts?: Record<string, string>;
};

export function readMissionChoices(repository: string, mission: string): MissionLaunchChoices | null {
  const key = missionKey(repository, mission);
  const kept = readStoredChoices(key, localStorage);
  if (!kept) return null;
  return { host: kept.host, code_from: kept.code_from, job_hosts: storedJobHosts(key) };
}

/** The job hosts kept under `key`: each a job and a host name; any other dropped. */
function storedJobHosts(key: string): Record<string, string> {
  try {
    const found = (JSON.parse(localStorage.getItem(key) ?? "null") as { job_hosts?: unknown } | null)?.job_hosts;
    if (!found || typeof found !== "object") return {};
    return Object.fromEntries(Object.entries(found).filter(([, host]) => typeof host === "string" && host !== ""));
  } catch {
    return {};
  }
}

export function keepMissionChoices(repository: string, mission: string, choices: MissionLaunchChoices | null): void {
  if (choices) localStorage.setItem(missionKey(repository, mission), JSON.stringify(choices));
  else localStorage.removeItem(missionKey(repository, mission));
}

/** The choices kept for `repository`; null: none (or unreadable). */
export function readChoices(repository: string, storage: Pick<Storage, "getItem"> = localStorage): KeptLaunchChoices | null {
  return readStoredChoices(keyOf(repository), storage);
}

function readStoredChoices(key: string, storage: Pick<Storage, "getItem">): KeptLaunchChoices | null {
  try {
    const kept = JSON.parse(storage.getItem(key) ?? "null") as Partial<KeptLaunchChoices> | null;
    if (!kept || typeof kept !== "object") return null;
    return {
      host: typeof kept.host === "string" ? kept.host : null,
      gpus: Number.isInteger(kept.gpus) && kept.gpus! >= 0 ? kept.gpus! : null,
      walltime: typeof kept.walltime === "string" ? kept.walltime : null,
      code_from: kept.code_from === "commit" || kept.code_from === "working_tree" ? kept.code_from : null,
      fresh_env: kept.fresh_env === true,
      // Each an option and a finite, non-negative number of seconds; any other dropped.
      engine: kept.engine && typeof kept.engine === "object" ? Object.fromEntries(Object.entries(kept.engine).filter(
        ([option, value]) => option.startsWith("--") && typeof value === "number" && Number.isFinite(value) && value >= 0)) : {},
    };
  } catch {
    return null;
  }
}

/** Keep `choices` for `repository`'s next launch; null: forget them. */
export function keepChoices(repository: string, choices: KeptLaunchChoices | null, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  if (choices) storage.setItem(keyOf(repository), JSON.stringify(choices));
  else storage.removeItem(keyOf(repository));
}
