/** Renaming a mission: the pencil beside its name changes what it is called (the `name` its file gives it), not its
 * file's name. The two differ whenever the file has a name of its own, as an analysis mission's always does. */

import { ActionIcon, Tooltip } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { RenameMissionDialog } from "../configs/RenameFile";

/** The icon button (named by its tooltip) renaming the mission of the file at `path`, called `name` now, its plan
 * reviewed first; `onRenamed` is given the file's new path when the file followed. */
export function RenameMission({ path, name, onRenamed }: { path: string; name: string; onRenamed?: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label="Rename the mission">
        <ActionIcon size="sm" variant="subtle" aria-label="Rename the mission" onClick={() => setOpen(true)}>
          <ActionGlyph action="rename" size={16} />
        </ActionIcon>
      </Tooltip>
      <RenameMissionDialog path={path} name={name} opened={open} onClose={() => setOpen(false)} {...(onRenamed ? { onRenamed } : {})} />
    </>
  );
}
