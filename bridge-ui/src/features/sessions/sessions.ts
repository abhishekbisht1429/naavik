/** The repository's sessions as the Sessions window lists them: by
 * session type, then by folder (a quiet heading), filtered by name. */

import type { Model } from "../../api/models";

export type ConfigFile = Model<"ConfigFileView">;

export interface Folder {
  /** The folder, from the repository's root ("" for its root). */
  folder: string;
  sessions: ConfigFile[];
}

export function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

export function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.ya?ml$/, "");
}

/** The sessions of `sessionType`, by folder (sorted), each folder's by
 * name, those whose path holds `filter` (any case). A session that cannot
 * be read has no type: it is listed under every type, with its problem. */
export function sessionFolders(files: ConfigFile[], sessionType: string, filter: string): Folder[] {
  const wanted = filter.trim().toLowerCase();
  const sessions = files.filter(
    (file) =>
      file.kind === "session" &&
      (file.session_type === sessionType || file.session_type == null) &&
      file.path.toLowerCase().includes(wanted),
  );
  const folders = new Map<string, ConfigFile[]>();
  for (const session of sessions) {
    const folder = folderOf(session.path);
    folders.set(folder, [...(folders.get(folder) ?? []), session]);
  }
  return [...folders.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([folder, items]) => ({ folder, sessions: items.sort((a, b) => nameOf(a.path).localeCompare(nameOf(b.path))) }));
}

/** How many sessions of each type there are (unreadable ones apart). */
export function countsByType(files: ConfigFile[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) {
    if (file.kind === "session" && file.session_type) counts.set(file.session_type, (counts.get(file.session_type) ?? 0) + 1);
  }
  return counts;
}

/** A session type as a tab says it ("training" -> "Training"). */
export function typeLabel(sessionType: string): string {
  return sessionType.charAt(0).toUpperCase() + sessionType.slice(1);
}
