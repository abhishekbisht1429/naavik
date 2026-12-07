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

/** Nothing chosen: each as the project or the host says. */
export const NO_CHOICES: LaunchChoices = { host: null, gpus: null, walltime: null, code_from: null, fresh_env: false };

const keyOf = (repository: string) => `naavik.launchChoices.v1:${repository}`;
const missionKey = (repository: string, mission: string) => `naavik.missionLaunchChoices.v1:${JSON.stringify([repository, mission])}`;

export type MissionLaunchChoices = Pick<LaunchChoices, "host" | "code_from">;

export function readMissionChoices(repository: string, mission: string): MissionLaunchChoices | null {
  return readStoredChoices(missionKey(repository, mission), localStorage);
}

export function keepMissionChoices(repository: string, mission: string, choices: MissionLaunchChoices | null): void {
  if (choices) localStorage.setItem(missionKey(repository, mission), JSON.stringify(choices));
  else localStorage.removeItem(missionKey(repository, mission));
}

/** The choices kept for `repository`; null: none (or unreadable). */
export function readChoices(repository: string, storage: Pick<Storage, "getItem"> = localStorage): LaunchChoices | null {
  return readStoredChoices(keyOf(repository), storage);
}

function readStoredChoices(key: string, storage: Pick<Storage, "getItem">): LaunchChoices | null {
  try {
    const kept = JSON.parse(storage.getItem(key) ?? "null") as Partial<LaunchChoices> | null;
    if (!kept || typeof kept !== "object") return null;
    return {
      host: typeof kept.host === "string" ? kept.host : null,
      gpus: Number.isInteger(kept.gpus) && kept.gpus! >= 0 ? kept.gpus! : null,
      walltime: typeof kept.walltime === "string" ? kept.walltime : null,
      code_from: kept.code_from === "commit" || kept.code_from === "working_tree" ? kept.code_from : null,
      fresh_env: kept.fresh_env === true,
    };
  } catch {
    return null;
  }
}

/** Keep `choices` for `repository`'s next launch; null: forget them. */
export function keepChoices(repository: string, choices: LaunchChoices | null, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  if (choices) storage.setItem(keyOf(repository), JSON.stringify(choices));
  else storage.removeItem(keyOf(repository));
}
