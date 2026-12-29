/** What a mission is called, in one place. A mission file's path need not follow its name: a mission drafted from a
 * session is saved under that session's name, and a saved file keeps its path when its `name` changes. So wherever a
 * mission is named as a mission (Home and every map, its ring, the trail, the cards, a link back to it) it is called
 * by `missionName`; only where its file is meant (rename, delete, a path line) by its file's name. */

import { useDomain } from "../../api/hooks";
import { fileName } from "../components/SharedFile";

/** A mission's name: the `name` its file gives itself (`declared`: the bridge's `declared_name`), else, its file not
 * read or gone, the name its launches recorded (`recorded`), else its file's name. */
export function missionName(path: string, declared?: string | null, recorded?: string | null): string {
  return declared || recorded || fileName(path);
}

/** `missionName` of the mission file at `path` (null: none), its `name` read from the files the bridge reads. */
export function useMissionName(path: string | null, recorded: string | null = null): string | null {
  const graph = useDomain("/api/v1/config-graph", {}, { enabled: path !== null, staleTime: 60_000 });
  if (path === null) return null;
  return missionName(path, graph.data?.files.find((file) => file.path === path)?.declared_name, recorded);
}
