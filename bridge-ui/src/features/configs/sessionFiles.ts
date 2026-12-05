/** The repository's session files offered as choices for a session of one
 * type (`training`, `analysis`): the files of that type, then those that do
 * not load (their type unknown), shown with why and not choosable. */

import type { Model } from "../../api/models";

export type SessionFile = Model<"SessionFileView">;

export interface SessionFileChoice {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SessionFileGroup {
  group: string;
  items: SessionFileChoice[];
}

/** The groups of choices, empty groups left out. */
export function sessionFileChoices(files: SessionFile[], sessionType: string): SessionFileGroup[] {
  const ofType = files.filter((file) => file.session_type === sessionType).map((file) => ({ value: file.path, label: file.path }));
  const unloaded = files
    .filter((file) => file.session_type === null)
    .map((file) => ({ value: file.path, label: `${file.path} (does not load: ${file.problem ?? "unknown"})`, disabled: true }));
  return [
    { group: `${sessionType[0]!.toUpperCase()}${sessionType.slice(1)} session files`, items: ofType },
    { group: "Not loading", items: unloaded },
  ].filter((group) => group.items.length > 0);
}
