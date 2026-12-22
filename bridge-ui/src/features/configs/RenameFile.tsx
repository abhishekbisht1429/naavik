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

/** The queries a rename changes besides the file lists (`FILE_QUERIES`, read when it is done: the session list
 * imports this module through its cards): the launches listed under the file. */
const LAUNCH_QUERIES = ["/api/v1/missions", "/api/v1/launched-files", "/api/v1/mission-files", "/api/v1/graphs/file-and-launch"];

/** The icon button (named by its tooltip) renaming the file at `path`, with its plan reviewed first; `disabled`
 * says why it cannot be renamed now; `onRenamed` is given the file's new path. */
export function RenameFile({ path, disabled = null, onRenamed }: {
  path: string; disabled?: string | null; onRenamed?: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label={disabled ?? "Rename"}>
        <ActionIcon size="sm" variant="subtle" aria-label="Rename" disabled={disabled !== null} onClick={() => setOpen(true)}>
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
      {opened && <RenameReview path={path} initial={name ?? fileName(path)} onClose={onClose} onRenamed={onRenamed} />}
    </Modal>
  );
}

function RenameReview({ path, initial, onClose, onRenamed }: {
  path: string; initial: string; onClose: () => void; onRenamed?: (path: string) => void | undefined;
}) {
  const [name, setName] = useState(initial);
  const settled = useDebounced(name, RENAME_CHECK_AFTER_MS);
  const asked = settled.trim() !== "" && settled !== fileName(path);
  const plan = useDomainPost("/api/v1/file-renames/plan", asked ? { path, name: settled } : null);
  const rename = useDomainChange("/api/v1/file-renames");
  const queries = useQueryClient();
  const pins = usePinnedFiles();
  const current = asked && settled === name && !plan.isFetching ? plan.data : undefined;
  return (
    <Stack gap="sm">
      <TextInput label="New name" description="In the same folder; every file naming it is changed to the new name"
        value={name} data-autofocus onChange={(event) => { setName(event.currentTarget.value); rename.reset(); }} />
      {plan.error && <ErrorPanel error={plan.error} />}
      {current && <MovePlan plan={current} />}
      {current && <MissionNames plan={current} />}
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

/** A renamed mission file's name (which starts its launches' IDs) following the file's. */
function MissionNames({ plan }: { plan: Model<"FileRenamePlanView"> }) {
  return plan.mission_names.map((change) => (
    <Text key={change.file} size="sm">
      The mission's name, which starts its launches' IDs, changes too: <Text span ff="monospace">{change.old} → {change.new}</Text>
    </Text>
  ));
}
