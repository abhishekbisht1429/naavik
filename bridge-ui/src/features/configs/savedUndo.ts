/**
 * Undo and redo of a file's saved changes: the versions its config history
 * recorded (`/config-versions`), newest first. They survive reloads and
 * restarts; a page's own unsaved edits are undone in memory before these.
 */

import { useDomain, useDomainChange } from "../../api/hooks";
import type { ApiError } from "../../api/client";

/** The histories: session files with the shared files they include, and mission files. */
export type HistoryKind = "session-configs" | "mission-files";

export interface SavedUndo {
  /** Whether a saved change can be undone (redone) now. */
  canUndo: boolean;
  canRedo: boolean;
  /** What undo (redo) would do, or why it cannot (an edit made outside naavik). */
  undoLabel: string;
  redoLabel: string;
  undo: () => void;
  redo: () => void;
  /** An undo or redo is running. */
  stepping: boolean;
  /** Why the last undo or redo was refused (another change since, say); cleared by the next. */
  error: ApiError | null;
  clearError: () => void;
  /** Read the undo state again (after a save). */
  refresh: () => void;
}

/**
 * Undo and redo of `file`'s saved changes in its `kind` history; `onStepped`
 * reads the page's files again once one is done. `blocked`: why they wait
 * (unsaved edits on top, a save running), or null.
 */
export function useSavedUndo(kind: HistoryKind, file: string, onStepped: () => unknown, blocked: string | null): SavedUndo {
  const state = useDomain("/api/v1/config-versions/undo-state", { params: { query: { kind, file } } });
  const undo = useDomainChange("/api/v1/config-versions/undo");
  const redo = useDomainChange("/api/v1/config-versions/redo");
  const stepping = undo.isPending || redo.isPending;
  const after = { onSuccess: () => { void state.refetch(); void onStepped(); },
    onError: () => { void state.refetch(); } };
  const step = (which: typeof undo, other: typeof undo) => {
    other.reset();
    which.mutate({ kind, file }, after);
  };
  const next = state.data?.undo;
  const back = state.data?.redo;
  const barrier = state.data?.barrier;
  const outside = !next && barrier
    ? `Changed outside naavik on ${new Date(barrier.time).toLocaleString()}; earlier versions are in History` : null;
  return {
    canUndo: Boolean(next) && !blocked && !stepping,
    canRedo: Boolean(back) && !blocked && !stepping,
    undoLabel: blocked && next ? blocked : next ? `Undo: ${next.summary || next.origin}` : outside ?? "Nothing to undo",
    redoLabel: blocked && back ? blocked : back ? `Redo: ${back.summary || back.origin}` : "Nothing to redo",
    undo: () => step(undo, redo),
    redo: () => step(redo, undo),
    stepping,
    error: undo.error ?? redo.error,
    clearError: () => { undo.reset(); redo.reset(); },
    refresh: () => { void state.refetch(); },
  };
}
