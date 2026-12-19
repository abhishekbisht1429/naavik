/**
 * History: the saved versions of a file's config history (`/config-versions`),
 * newest first, bursts folded; what each changed, how it differs from the
 * file now, and restoring the files as a version had them (itself a version,
 * so it can be undone).
 */

import { ActionIcon, Alert, Badge, Box, Button, Code, Drawer, Group, Loader, Stack, Text, Tooltip } from "@mantine/core";
import { useState } from "react";

import { useDomain, useDomainChange } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { at } from "../../ui/format";
import { type ConfigVersion, historyRows, originColour } from "./history";
import type { HistoryKind } from "./savedUndo";

/** How many versions are read at a time ("Load older" reads that many more). */
const PAGE = 50;

/** What the drawer compares: a version's own change, or a version with the file now. */
type Shown = { version: ConfigVersion; with: "its change" | "now" };

/** The header's History button and its drawer. `onRestored`: read the page's files again. */
export function HistoryButton({ kind, file, onRestored, disabled }: {
  kind: HistoryKind; file: string; onRestored: () => unknown; disabled?: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label="History of saved changes">
        <ActionIcon size="sm" variant="subtle" aria-label="History" onClick={() => setOpen(true)}>
          <ActionGlyph action="history" size={16} />
        </ActionIcon>
      </Tooltip>
      <Drawer opened={open} onClose={() => setOpen(false)} title={`History of ${file}`} position="right" size="xl">
        {open && <ConfigHistory kind={kind} file={file} onRestored={onRestored} disabled={disabled ?? null} />}
      </Drawer>
    </>
  );
}

/** The versions of `file` in its `kind` history. `disabled`: why Restore waits (unsaved edits), or null. */
export function ConfigHistory({ kind, file, onRestored, disabled }: {
  kind: HistoryKind; file: string; onRestored: () => unknown; disabled: string | null;
}) {
  const [limit, setLimit] = useState(PAGE);
  const [shown, setShown] = useState<Shown | null>(null);
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  const listed = useDomain("/api/v1/config-versions", { params: { query: { kind, file, limit } } });
  const restore = useDomainChange("/api/v1/config-versions/restore");
  const versions = listed.data ?? [];
  const rows = historyRows(versions);
  const restoreTo = (version: ConfigVersion) => restore.mutate({ kind, version: version.id }, {
    onSuccess: () => { void listed.refetch(); void onRestored(); },
  });

  const line = (version: ConfigVersion, folded?: number, key?: string) => (
    <Group key={version.id} gap="xs" wrap="nowrap" align="flex-start" justify="space-between" aria-label={`Version ${version.id}`}>
      <Stack gap={2} style={{ minWidth: 0 }}>
        <Group gap={6} wrap="nowrap">
          <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>{at(version.time)}</Text>
          <Badge size="xs" variant="light" color={originColour(version.origin)} tt="none">{version.origin}</Badge>
          {(version.launches ?? []).map((launch) => (
            <Tooltip key={launch} label="A launch ran the file as this version has it">
              <Badge size="xs" variant="outline" color="green" tt="none">launched: {launch}</Badge>
            </Tooltip>
          ))}
        </Group>
        <Text size="sm">{version.summary || version.origin}</Text>
        {version.files.length > 0 && <Text size="xs" c="dimmed" ff="monospace" truncate>{version.files.join(", ")}</Text>}
        {folded !== undefined && key && (
          <Button size="compact-xs" variant="subtle" w="fit-content"
            onClick={() => setUnfolded((items) => new Set(items).add(key))}>
            {folded} earlier changes in this burst
          </Button>
        )}
      </Stack>
      <Group gap={4} wrap="nowrap">
        {version.parent && (
          <Button size="compact-xs" variant="subtle" onClick={() => setShown({ version, with: "its change" })}>Its change</Button>
        )}
        <Button size="compact-xs" variant="subtle" onClick={() => setShown({ version, with: "now" })}>Compare with now</Button>
        <Tooltip label={disabled ?? "Write the files back as this version has them (undoable)"}>
          <Button size="compact-xs" variant="light" disabled={disabled !== null || restore.isPending}
            onClick={() => restoreTo(version)}>Restore</Button>
        </Tooltip>
      </Group>
    </Group>
  );

  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Every save of this file from naavik, and every change made to it elsewhere (found at the next save), is kept
        in naavik&apos;s own history (not in the repository&apos;s Git).
      </Text>
      {listed.error && <ErrorPanel error={listed.error} title="The history cannot be read" />}
      {restore.error && <ErrorPanel error={restore.error} title="Nothing was restored" />}
      {restore.isSuccess && restore.data === null && (
        <Alert color="gray" py={6}>The files already were as that version has them.</Alert>
      )}
      {listed.isLoading && <Loader size="sm" />}
      {!listed.isLoading && versions.length === 0 && !listed.error && <Text size="sm">No saved versions yet.</Text>}
      <Stack gap="sm" aria-label="Versions">
        {rows.map((row) => {
          const [newest, ...rest] = row.versions;
          const key = newest!.id;
          if (rest.length === 0 || unfolded.has(key)) return <Box key={key}>{row.versions.map((version) => line(version))}</Box>;
          return <Box key={key}>{line(newest!, rest.length, key)}</Box>;
        })}
      </Stack>
      {versions.length >= limit && (
        <Button size="xs" variant="default" w="fit-content" onClick={() => setLimit((value) => value + PAGE)}
          loading={listed.isFetching}>Load older</Button>
      )}
      {shown && <Difference kind={kind} shown={shown} file={file} onClose={() => setShown(null)} />}
    </Stack>
  );
}

/** How a version differs: its own change (from the version before it), or from the file now. */
function Difference({ kind, shown, file, onClose }: { kind: HistoryKind; shown: Shown; file: string; onClose: () => void }) {
  const ownChange = shown.with === "its change" && shown.version.parent !== null;
  const changes = useDomain("/api/v1/config-versions/{version}/difference", {
    params: {
      path: { version: ownChange ? shown.version.parent! : shown.version.id },
      query: ownChange ? { kind, to: shown.version.id } : { kind, file: shown.version.files.includes(file) ? file : undefined },
    },
  });
  const title = ownChange ? `What ${at(shown.version.time)} changed` : `From ${at(shown.version.time)} to the file now`;
  return (
    <Stack gap="xs" aria-label="Difference">
      <Group justify="space-between">
        <Text fw={600} size="sm">{title}</Text>
        <Button size="compact-xs" variant="subtle" onClick={onClose}>Close</Button>
      </Group>
      {changes.error && <ErrorPanel error={changes.error} title="The difference cannot be read" />}
      {changes.data?.length === 0 && <Text size="sm" c="dimmed">No difference.</Text>}
      {changes.data?.map((change) => (
        <Stack key={change.path} gap={2}>
          <Text size="xs" ff="monospace" c="dimmed">
            {change.path}{!change.before_exists ? " (added)" : !change.after_exists ? " (removed)" : ""}
          </Text>
          <Code block>
            {change.difference.split("\n").map((text, index) => (
              <Text key={index} span ff="monospace" size="xs" display="block"
                c={text.startsWith("+") && !text.startsWith("+++") ? "teal" : text.startsWith("-") && !text.startsWith("---") ? "red" : undefined}>
                {text || " "}
              </Text>
            ))}
          </Code>
        </Stack>
      ))}
    </Stack>
  );
}
