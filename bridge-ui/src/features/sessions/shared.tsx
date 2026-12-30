/** A component a shared file gives is changed in that file, or copied into the session and changed there:
 * never in the session's file on top of it (`naavik.config_files.session_edit`). What is asked before the
 * first change of one, in its dialog and when a wire or a removal on the canvas would change it. */

import { Alert, Button, Code, Group, Modal, Stack, Text } from "@mantine/core";

import type { Model } from "../../api/models";
import type { ConfigNode, SessionComponent, SharedIn } from "../configs/session";
import { originFiles, sessionsSharing, sharedFilesOf } from "./canvas";

/** A shared component of the session. */
export interface SharedComponent {
  instance: string;
  /** Its entry's address. */
  entry: string;
  /** The shared files giving it. */
  files: string[];
  /** The session's own file sets values of it, on top of its shared file. */
  changedHere: boolean;
}

/** The components of `current`, a session, that shared files give, by instance. `saved`: the session as its
 * files are. */
export function sharedComponents(current: { session: ConfigNode; components: SessionComponent[]; shared?: SharedIn }, saved: ConfigNode,
  sessionFile: string): Map<string, SharedComponent> {
  return new Map(current.components.flatMap((item) => {
    const files = sharedFilesOf(current.shared?.[item.instance], item.path, current.session, sessionFile);
    return files.length === 0 ? [] : [[item.instance, {
      instance: item.instance, entry: item.path.join("."), files, changedHere: originFiles(saved, item.path).has(sessionFile),
    }] as const];
  }));
}

/** How many sessions use the files giving `items`, this one too. */
export function sessionsUsing(items: SharedComponent[], files: Model<"ConfigFileGraphView"> | undefined, session: string): string[] {
  return [...new Set([session, ...items.flatMap((item) => item.files.flatMap((file) => (files ? sessionsSharing(files, file, session) : [])))])];
}

const sessionsText = (count: number) => (count === 1 ? "this session only" : `${count} sessions`);

/** The ways to change `items`: in their shared file, or here. */
function Choices({ items, onEditShared, onCopy, onDrop }: {
  items: SharedComponent[];
  /** Absent: its shared file is being edited already. */
  onEditShared?: () => void;
  onCopy: () => void;
  onDrop: () => void;
}) {
  const changedHere = items.some((item) => item.changedHere);
  return (
    <Stack gap={4}>
      <Group gap="xs">
        {changedHere ? (
          <Button size="xs" variant="light" color="orange" onClick={onDrop}>Drop this session's changes</Button>
        ) : onEditShared && (
          <Button size="xs" variant="light" onClick={onEditShared}>Edit the shared file</Button>
        )}
        <Button size="xs" variant="light" onClick={onCopy}>Copy to this session</Button>
      </Group>
      <Text size="xs" c="dimmed">
        A copy is the whole component, written in this session's file: later changes of the shared file no longer reach it.
      </Text>
    </Stack>
  );
}

/** On a shared component's dialog: whose it is, and how it may be changed. */
export function SharedNotice({ item, sessions, editing, onEditShared, onCopy, onDrop }: {
  item: SharedComponent;
  /** The sessions using its shared file, this one first. */
  sessions: string[];
  /** Its shared file is being edited here. */
  editing: boolean;
  onEditShared: () => void;
  onCopy: () => void;
  onDrop: () => void;
}) {
  const others = sessions.slice(1);
  return (
    <Alert color={item.changedHere ? "orange" : editing ? "blue" : "gray"} p="xs" aria-label="Shared component"
      title={item.changedHere ? "Shared, with changes in this session" : editing ? "Editing the shared file" : "Shared: read-only here"}>
      <Stack gap="xs">
        <Text size="sm">
          <Code>{item.files.join(", ")}</Code>{" "}
          {item.changedHere ? "gives it, and this session's file sets values on top. To edit it, copy it into this session, or drop this session's changes to follow the shared file."
            : editing ? `is what a change here is written to. It is used by ${sessionsText(sessions.length)}.`
            : `gives it, used by ${sessionsText(sessions.length)}.`}
        </Text>
        {editing && !item.changedHere && others.length > 0 && <Text size="xs" c="dimmed" ff="monospace">{others.join(", ")}</Text>}
        <Choices items={[item]} onEditShared={editing ? undefined : onEditShared} onCopy={onCopy} onDrop={onDrop} />
      </Stack>
    </Alert>
  );
}

/** Asked when something done on the canvas (a wire, a removal) would change shared components. */
export function AskShared({ items, sessions, onEditShared, onCopy, onDrop, onCancel }: {
  items: SharedComponent[];
  sessions: string[];
  onEditShared: () => void;
  onCopy: () => void;
  onDrop: () => void;
  onCancel: () => void;
}) {
  const names = items.map((item) => item.instance).join(", ");
  const changedHere = items.filter((item) => item.changedHere).map((item) => item.instance);
  return (
    <Modal opened onClose={onCancel} title={`This changes ${names}, shared`}>
      <Stack gap="sm">
        <Text size="sm">
          <Code>{[...new Set(items.flatMap((item) => item.files))].join(", ")}</Code>{" "}
          gives {names}, used by {sessionsText(sessions.length)}. Make the change in the shared file, or in a copy of your own.
        </Text>
        {changedHere.length > 0 && (
          <Text size="sm" c="orange">
            This session's file already sets values of {changedHere.join(", ")} on top of the shared file. Dropping them does not make
            this change: make it again once they are gone.
          </Text>
        )}
        <Choices items={items} onEditShared={onEditShared} onCopy={onCopy} onDrop={onDrop} />
        <Group justify="flex-end">
          <Button size="xs" variant="default" onClick={onCancel}>Cancel</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
