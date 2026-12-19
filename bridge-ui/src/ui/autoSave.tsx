/**
 * Auto-save of a page's edit: the edit is saved by itself once its plan is
 * back and may be saved, one save at a time. A save that fails pauses it on
 * that page until a save succeeds (Retry) or the edit is discarded. Whether
 * pages auto-save is remembered per browser; off, they save on Save, as
 * before. Every save, auto or not, is recorded in the config history.
 */

import { Group, Switch, Text, Tooltip } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { useEffect, useRef } from "react";

/** Where the browser remembers whether pages auto-save. */
export const AUTO_SAVE_KEY = "naavik.auto-save";

/** Whether pages auto-save while the browser has not been told (on; tests that save by hand set it off). */
export const autoSaveDefault = { on: true };

/** Whether pages auto-save (on unless turned off), and turning it on or off. */
export function useAutoSavePreference(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useLocalStorage({ key: AUTO_SAVE_KEY, defaultValue: autoSaveDefault.on, getInitialValueInEffect: false });
  return [on, setOn];
}

/** The header's switch for auto-save. */
export function AutoSaveSwitch() {
  const [on, setOn] = useAutoSavePreference();
  return (
    <Tooltip label={on ? "Changes are saved as you make them" : "Changes wait in Changes until you save them"} openDelay={300}>
      <Switch size="xs" label="Auto-save" checked={on} onChange={(event) => setOn(event.currentTarget.checked)}
        style={{ flexShrink: 0 }} />
    </Tooltip>
  );
}

/**
 * Calls `save` once for each `edit` (an object, the same one while the edit
 * is unchanged) while `ready` says it may be saved now (auto-save on, its
 * plan back and saveable, no save running, not paused by a failure).
 */
export function useAutoSave(edit: unknown, ready: boolean, save: () => void): void {
  const saved = useRef<unknown>(null);
  useEffect(() => {
    if (!ready || saved.current === edit) return;
    saved.current = edit;
    save();
  });
}

/** What the last save did: when it ended, and what its history said. */
export interface LastSave {
  at: Date;
  /** Sessions besides this page's that the save changed. */
  alsoChanged?: number;
  /** Why the save, written, is not in the history yet (the next save records it). */
  historyProblem?: string | null;
}

/** The save state a page's header shows: saving, not saved (paused), or saved (when). */
export function SaveStatus({ saving, failed, last }: { saving: boolean; failed: boolean; last: LastSave | null }) {
  if (saving) return <Text size="xs" c="dimmed" role="status">Saving…</Text>;
  if (failed) return <Text size="xs" c="red" role="status">Not saved</Text>;
  if (!last) return null;
  const time = last.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const others = last.alsoChanged ? ` · also changed ${last.alsoChanged} other session${last.alsoChanged === 1 ? "" : "s"}` : "";
  return (
    <Tooltip label={last.historyProblem ? `Saved, not in the history yet: ${last.historyProblem}` : `Saved at ${time}`} openDelay={300}>
      <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
        <Text size="xs" c={last.historyProblem ? "orange" : "dimmed"} role="status">Saved{others}</Text>
      </Group>
    </Tooltip>
  );
}

/** Whether a save failed because the history cannot record it (then it may be saved without history). */
export function historyUnavailable(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "history_unavailable";
}
