/** What a change did to where the repository's things are: files moved (a rename, a move into a campaign, one
 * undone), and files, launches and campaigns deleted. Read from the change's own answer, so whatever holds
 * addresses (the page tabs and their trails) follows every route that moves or deletes, wherever it was asked. */

import type { Model } from "./models";

export interface Relocation {
  /** Where each file moved is now, by where it was. */
  moved: Record<string, string>;
  /** Deleted. */
  gone: { files: string[]; launches: string[]; campaigns: string[] };
}

/** What the change at the POST route `path`, asked `body` and answering `answer`, moved or deleted; null: nothing.
 * (A plan of one has moved nothing yet.) */
export function relocationIn(path: string, body: unknown, answer: unknown): Relocation | null {
  if (path.endsWith("/plan") || !answer) return null;
  const { moves = [] } = answer as { moves?: Model<"FileMoveView">[] };
  const relocation: Relocation = {
    moved: Object.fromEntries(moves.map((move) => [move.source, move.destination])),
    gone: { files: [], launches: [], campaigns: [] },
  };
  if (path === "/api/v1/deletions") {
    const { files, launches } = answer as Model<"DeletionView">;
    relocation.gone = {
      files: files.filter((each) => !each.back).map((each) => each.path),
      launches: launches.filter((each) => !each.back).map((each) => each.launch),
      campaigns: (body as { campaigns?: string[] }).campaigns ?? [],
    };
  }
  return moves.length || Object.values(relocation.gone).some((each) => each.length) ? relocation : null;
}
