/** Browser-local shortcuts for repository files, shared by the file lists. */

import { ActionIcon, Tooltip } from "@mantine/core";
import { IconPin, IconPinFilled } from "@tabler/icons-react";

import { usePins } from "../../ui/pins";

/** The repository files pinned in this browser (`usePins("files")`). */
export function usePinnedFiles() {
  return usePins("files");
}

export type FilePins = ReturnType<typeof usePinnedFiles>;

export function PinFile({ path, pins }: { path: string; pins: FilePins }) {
  const pinned = pins.isPinned(path);
  const label = `${pinned ? "Unpin" : "Pin"} ${path}`;
  return (
    <Tooltip label={label}>
      <ActionIcon size="xs" variant={pinned ? "light" : "subtle"} aria-label={label}
        aria-pressed={pinned} disabled={!pins.ready} onClick={() => pins.toggle(path)}>
        {pinned ? <IconPinFilled size={14} /> : <IconPin size={14} />}
      </ActionIcon>
    </Tooltip>
  );
}

export function pinnedFirst<T>(items: T[], pathOf: (item: T) => string, isPinned: (path: string) => boolean): T[] {
  return [...items.filter((item) => isPinned(pathOf(item))), ...items.filter((item) => !isPinned(pathOf(item)))];
}
