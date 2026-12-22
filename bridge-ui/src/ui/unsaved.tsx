/** A page's unsaved changes: its tab shows a dot while it has some, and
 * leaving the page in its tab, or closing the tab, asks first. */

import { Button, Group, Modal, Text } from "@mantine/core";
import { useBlocker } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useEffect } from "react";

/** Set by the tab a page is in: whether the page has unsaved changes. */
export const UnsavedContext = createContext<
  ((unsaved: boolean) => void) | null
>(null);

/** Asks whether to leave changes that are not saved. */
export function LeaveDialog({
  opened,
  onStay,
  onLeave,
  children,
}: {
  opened: boolean;
  onStay: () => void;
  onLeave: () => void;
  /** What it asks (of a page, unless given). */
  children?: ReactNode;
}) {
  return (
    <Modal opened={opened} onClose={onStay} title="Unsaved changes" centered>
      {children ?? (
        <Text size="sm">
          This page has changes that are not saved. Leave it, losing them?
        </Text>
      )}
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={onStay}>
          Stay
        </Button>
        <Button color="red" onClick={onLeave}>
          Leave
        </Button>
      </Group>
    </Modal>
  );
}

/** While `unsaved`, closing or reloading the control room asks first. */
export function useAskBeforeUnload(unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved) return;
    const onLeave = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [unsaved]);
}

/** Says that the page has unsaved changes (`unsaved`); returns the dialog
 * that asks before the page is left, for the page to render. */
export function useUnsavedChanges(unsaved: boolean): ReactNode {
  const mark = useContext(UnsavedContext);
  useEffect(() => mark?.(unsaved), [mark, unsaved]);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      unsaved && current.pathname !== next.pathname,
    withResolver: true,
    // The tabs ask before the control room itself is closed or reloaded.
    enableBeforeUnload: false,
  });
  return (
    <LeaveDialog
      opened={blocker.status === "blocked"}
      onStay={() => blocker.reset?.()}
      onLeave={() => blocker.proceed?.()}
    />
  );
}
