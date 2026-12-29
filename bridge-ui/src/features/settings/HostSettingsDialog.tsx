/** A host's settings in a dialog over what is shown (`HostSettingsPage` is
 * the same form as a page). Closed or left with changes not saved, it asks
 * first. */

import { Modal, Text } from "@mantine/core";
import { type KeyboardEvent, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { ActionIconLink, AnchorLink, opensHere } from "../../ui/links";
import { LeaveDialog, useAskBeforeUnload, useUnsavedChanges } from "../../ui/unsaved";
import { HostSettingsForm } from "./SettingsForm";

export function HostSettingsDialog({ host, onClose }: { host: string; onClose: () => void }) {
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const leaving = useUnsavedChanges(dirty);
  useAskBeforeUnload(dirty);
  const close = () => (dirty ? setAsking(true) : onClose());
  // Escape closes the dialog it is pressed in: not this one from a dialog opened over it, nor what is behind.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (!event.defaultPrevented && event.currentTarget.contains(event.target as Node)) close();
  };
  return (
    <>
      <Modal opened onClose={close} closeOnEscape={false} onKeyDown={onKeyDown} title={`Settings of ${host}`} size="xl">
        <HostSettingsForm host={host} onDirty={setDirty} />
        <LeaveDialog opened={asking} onStay={() => setAsking(false)} onLeave={onClose}>
          <Text size="sm">These settings have changes that are not saved. Close them, losing the changes?</Text>
        </LeaveDialog>
      </Modal>
      {leaving}
    </>
  );
}

/** A link to a host's settings that shows them in a dialog: the gear, or `children`. With Cmd or Ctrl held they
 * open as a page in a tab. */
export function HostSettingsLink({ host, children }: { host: string; children?: string }) {
  const [open, setOpen] = useState(false);
  const here = opensHere(() => setOpen(true));
  return (
    <>
      {children !== undefined
        ? <AnchorLink to="/hosts/$host/settings" params={{ host }} size="sm" {...here}>{children}</AnchorLink>
        : (
          <ActionIconLink to="/hosts/$host/settings" params={{ host }} size="sm" variant="subtle" color="gray" aria-label={`Settings of ${host}`}
            title={`Settings of ${host}`} {...here}>
            <ActionGlyph action="settings" size={16} />
          </ActionIconLink>
        )}
      {open && <HostSettingsDialog host={host} onClose={() => setOpen(false)} />}
    </>
  );
}
