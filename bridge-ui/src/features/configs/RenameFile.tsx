/** Renaming a session, mission or shared component file: a new name in its folder, planned as it is typed (every
 * file naming it rewritten, a mission's name following its file's), then renamed and recorded in its history, so
 * its launches stay with it and Undo takes it back. */

import { ActionIcon, Button, Group, Modal, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ActionGlyph } from "../../ui/actionIcons";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { MovePlan } from "../campaigns/sharedFileMoves";
import { fileName } from "../components/SharedFile";
import { FILE_QUERIES } from "../sessions/SessionList";
import { usePinnedFiles } from "./pinnedFiles";

/** How long typing settles before a new name is planned. */
export const RENAME_CHECK_AFTER_MS = 300;

/** What is renamed: a file (its name in its folder), or a mission (the `name` its file gives it: what it is called
 * everywhere; its file follows only when it was named after the mission). Each is planned as it is typed, reviewed,
 * then done and recorded the same way. */
const RENAMES = {
  file: {
    plan: "/api/v1/file-renames/plan", change: "/api/v1/file-renames",
    description: "In the same folder; every file naming it is changed to the new name",
  },
  mission: {
    plan: "/api/v1/mission-renames/plan", change: "/api/v1/mission-renames",
    description: "What the mission is called everywhere, and what starts the IDs of its next launches",
  },
} as const;

/** The queries a rename changes besides the file lists (`FILE_QUERIES`, read when it is done: the session list
 * imports this module through its cards): the launches listed under the file. */
const LAUNCH_QUERIES = ["/api/v1/missions", "/api/v1/launched-files", "/api/v1/mission-files", "/api/v1/graphs/file-and-launch"];

/** The icon button (named by its tooltip, `label`: "Rename" unless something else beside it is renamed too) renaming
 * the file at `path`, with its plan reviewed first; `disabled` says why it cannot be renamed now; `onRenamed` is
 * given the file's new path. */
export function RenameFile({ path, disabled = null, label = "Rename", onRenamed }: {
  path: string; disabled?: string | null; label?: string; onRenamed?: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label={disabled ?? label}>
        <ActionIcon size="sm" variant="subtle" aria-label={label} disabled={disabled !== null} onClick={() => setOpen(true)}>
          <ActionGlyph action="rename" size={16} />
        </ActionIcon>
      </Tooltip>
      <RenameFileDialog path={path} opened={open} onClose={() => setOpen(false)} {...(onRenamed ? { onRenamed } : {})} />
    </>
  );
}

/** The rename of the file at `path` in a dialog, reviewed before it is done: its new name starting as `name` (as the
 * mission builder offers its mission's name), else as it is. */
export function RenameFileDialog({ path, name, opened, onClose, onRenamed }: {
  path: string; name?: string; opened: boolean; onClose: () => void; onRenamed?: (path: string) => void;
}) {
  return (
    <Modal opened={opened} onClose={onClose} title={`Rename ${fileName(path)}`} size="lg">
      {opened && <RenameReview what="file" path={path} now={fileName(path)} initial={name ?? fileName(path)} onClose={onClose} onRenamed={onRenamed} />}
    </Modal>
  );
}

/** The rename of the mission of the mission file at `path`, called `name` now, in a dialog, reviewed before it is
 * done; `onRenamed` is given its file's new path when the file followed its mission's name. */
export function RenameMissionDialog({ path, name, opened, onClose, onRenamed }: {
  path: string; name: string; opened: boolean; onClose: () => void; onRenamed?: (path: string) => void;
}) {
  return (
    <Modal opened={opened} onClose={onClose} title={`Rename the mission ${name}`} size="lg">
      {opened && <RenameReview what="mission" path={path} now={name} initial={name} onClose={onClose} onRenamed={onRenamed} />}
    </Modal>
  );
}

/** The new name typed, its plan, and the rename: of the file at `path`, or of its mission (`what`); `now`: the
 * name it has. */
function RenameReview({ what, path, now, initial, onClose, onRenamed }: {
  what: keyof typeof RENAMES; path: string; now: string; initial: string; onClose: () => void;
  onRenamed?: (path: string) => void | undefined;
}) {
  const [name, setName] = useState(initial);
  const settled = useDebounced(name, RENAME_CHECK_AFTER_MS);
  const asked = settled.trim() !== "" && settled !== now;
  const plan = useDomainPost(RENAMES[what].plan, asked ? { path, name: settled } : null);
  const rename = useDomainChange(RENAMES[what].change);
  const queries = useQueryClient();
  const pins = usePinnedFiles();
  const current = asked && settled === name && !plan.isFetching ? plan.data : undefined;
  return (
    <Stack gap="sm">
      <TextInput label="New name" description={RENAMES[what].description}
        value={name} data-autofocus onChange={(event) => { setName(event.currentTarget.value); rename.reset(); }} />
      {plan.error && <ErrorPanel error={plan.error} />}
      {current && <MovePlan plan={current} />}
      {current && what === "file" && <MissionNames plan={current} />}
      {current?.movable && what === "mission" && <ItsFile path={path} plan={current} />}
      {current?.movable && (
        <Text size="xs" c="dimmed">Its launches stay listed under it. Undo in its history takes the new name back.</Text>
      )}
      {rename.error && <ErrorPanel error={rename.error} title="Nothing was renamed" />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button disabled={!current?.movable} loading={rename.isPending}
          onClick={() => rename.mutate({ path, name: settled }, {
            onSuccess: (done) => {
              const renamed = done.moves[0]?.destination;
              for (const key of [...FILE_QUERIES, ...LAUNCH_QUERIES]) void queries.invalidateQueries({ queryKey: [key] });
              onClose();
              if (renamed) {
                pins.follow(path, renamed);
                onRenamed?.(renamed);
              }
            },
          })}>
          Rename
        </Button>
      </Group>
    </Stack>
  );
}

/** What a mission's rename does to its file: renamed with it when it was named after the mission, else kept (an
 * analysis mission's file is named by when it was made). */
function ItsFile({ path, plan }: { path: string; plan: Model<"FileRenamePlanView"> }) {
  const moved = plan.moves[0];
  return (
    <Text size="sm">
      {moved
        ? <>Its file, named after it, is renamed too: <Text span ff="monospace">{fileName(moved.source)} → {fileName(moved.destination)}</Text></>
        : <>Its file keeps its name, <Text span ff="monospace">{fileName(path)}</Text>: only what the mission is called changes.</>}
    </Text>
  );
}

/** A renamed mission file's name (which starts its launches' IDs) following the file's. */
function MissionNames({ plan }: { plan: Model<"FileRenamePlanView"> }) {
  return plan.mission_names.map((change) => (
    <Text key={change.file} size="sm">
      The mission's name, which starts its launches' IDs, changes too: <Text span ff="monospace">{change.old} → {change.new}</Text>
    </Text>
  ));
}
