/** What the two origins of a registered component are called: the project
 * by its repository's name, the framework by its own. */

import { useDomain } from "../../api/hooks";

export type Origin = "project" | "framework";

/** The last part of the repository's path; "Project" while it is not known. */
export function projectName(repository: string | undefined): string {
  return repository?.split("/").filter(Boolean).at(-1) ?? "Project";
}

export function useOriginNames(): Record<Origin, string> {
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  return { project: projectName(meta.data?.repository), framework: "Naavik" };
}
