/** Duplicating a session file: a copy under a new name in its folder, its comments and text kept and its includes
 * naming the same shared files. It is an edit with no changes saved as a new file (`POST /configs`), so it never
 * replaces a file, and a session that does not load is refused, saying why. */

import { ActionIcon, Button, Group, Modal, Stack, TextInput, Tooltip } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useDomain, useDomainChange } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { fileName } from "../components/SharedFile";
import { freeName } from "../missions/draft";
import { FILE_QUERIES } from "../sessions/SessionList";

/** The folder `path` is in, with its "/" (none: the repository's root). */
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** Why `name` cannot be a new file's beside those named `taken`; null when it can. */
function refusalOf(name: string, taken: string[]): string | null {
  if (/[\\/]/.test(name)) return "A file name, without folders: the copy goes in the same folder";
  if (name.startsWith(".")) return "A file name cannot start with a dot";
  return taken.includes(name) ? `${name} already exists in this folder` : null;
}

/** The icon button duplicating the session file at `path`, its copy named in a dialog; `disabled` says why it cannot
 * be duplicated now; `onDuplicated` is given the copy's path. */
export function DuplicateSession({ path, disabled = null, onDuplicated }: {
  path: string; disabled?: string | null; onDuplicated: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Tooltip label={disabled ?? "Duplicate"}>
        <ActionIcon size="sm" variant="subtle" aria-label="Duplicate" disabled={disabled !== null} onClick={() => setOpen(true)}>
          <ActionGlyph action="duplicate" size={16} />
        </ActionIcon>
      </Tooltip>
      <Modal opened={open} onClose={close} title={`Duplicate ${fileName(path)}`} size="lg">
        {open && <CopyNamed path={path} onClose={close} onDuplicated={onDuplicated} />}
      </Modal>
    </>
  );
}

function CopyNamed({ path, onClose, onDuplicated }: { path: string; onClose: () => void; onDuplicated: (path: string) => void }) {
  // As it is on disk now: the copy is refused for a file changed since it was read.
  const session = useDomain("/api/v1/configs/{path}", { params: { path: { path } } }, { staleTime: 0 });
  const files = useDomain("/api/v1/config-graph", {});
  const save = useDomainChange("/api/v1/configs");
  const queries = useQueryClient();
  const [typed, setTyped] = useState<string | null>(null);
  const folder = folderOf(path);
  const taken = (files.data?.files ?? []).filter((file) => folderOf(file.path) === folder).map((file) => fileName(file.path));
  // The name offered waits for those taken, so that it does not change once shown.
  const shown = typed ?? (files.data || files.error ? freeName(taken, `${fileName(path)}-copy`) : "");
  const name = shown.trim().replace(/\.ya?ml$/, "");
  const refusal = refusalOf(name, taken);
  const target = `${folder}${name}.yaml`;
  const read = session.isFetching ? undefined : session.data;
  const ready = read !== undefined && name !== "" && refusal === null;
  const duplicate = () => {
    if (!ready || save.isPending) return;
    save.mutate({
      edit: { base_file: read.path, sources: read.sources.map(({ path, sha256 }) => ({ path, sha256 })), overrides: [] },
      target,
    }, {
      onSuccess: (saved) => {
        for (const key of FILE_QUERIES) void queries.invalidateQueries({ queryKey: [key] });
        onClose();
        onDuplicated(saved.path);
      },
    });
  };
  return (
    <form onSubmit={(event) => { event.preventDefault(); duplicate(); }}>
      <Stack gap="sm">
        <TextInput label="Name" description={`written as ${folder}${name || "<name>"}.yaml`} error={refusal}
          value={shown} data-autofocus onChange={(event) => { setTyped(event.currentTarget.value); save.reset(); }} />
        {session.error && <ErrorPanel error={session.error} title="Could not read the session" />}
        {save.error && <ErrorPanel error={save.error} title="Not duplicated" />}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!ready} loading={save.isPending}>Duplicate</Button>
        </Group>
      </Stack>
    </form>
  );
}
