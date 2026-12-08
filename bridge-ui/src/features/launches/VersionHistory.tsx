/** A mission file's version now, as a tag, and the versions its launches ran: each with when it was
 * first launched and how many launches ran it, its file shown or compared with the file now. */

import { Badge, Button, Drawer, Group, Stack, Text, Tooltip } from "@mantine/core";
import { useState } from "react";

import { usePaged } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { columnsOf, DataTable } from "../../ui/DataTable";
import { at } from "../../ui/format";
import { type Comparison, FileComparison } from "./MissionLaunches";
import { currentVersionText, type VersionEntry, versionHistory } from "./versions";

/** The launches of `file` (those the Launches section lists too: one request for both). */
function useLaunchesOf(file: string) {
  return usePaged("/api/v1/missions", { params: { query: { launched_file: file } } });
}

/** The file's version now ("v3", or not launched yet), and Version history beside it. `versionOf`: whose
 * version it is (a generated mission file's is its session file's). */
export function VersionTag({ file, currentVersion, versionOf }: {
  file: string; currentVersion: string | null; versionOf: "mission file" | "session file";
}) {
  const launches = useLaunchesOf(file);
  const [open, setOpen] = useState(false);
  const text = currentVersionText(launches.items, currentVersion);
  const history = versionHistory(launches.items, currentVersion);
  return (
    <Group gap="xs" aria-label="Mission file version">
      {text !== null && (
        <Tooltip label={`The version of the ${versionOf} as it is now: v1, v2, … in the order each was first launched`}>
          <Badge variant="light" color={text.startsWith("v") ? "green" : "yellow"} tt="none">
            {text.startsWith("v") ? `${text} · current file` : text}
          </Badge>
        </Tooltip>
      )}
      <Button size="xs" variant="light" leftSection={<ActionGlyph action="history" />} onClick={() => setOpen(true)}
        disabled={history.length === 0} title={history.length === 0 ? "No launch has run it yet" : undefined}>
        Version history
      </Button>
      <Drawer opened={open} onClose={() => setOpen(false)} title="Version history" position="right" size="xl">
        <VersionList history={history} />
      </Drawer>
    </Group>
  );
}

function VersionList({ history }: { history: VersionEntry[] }) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const column = columnsOf<VersionEntry>();
  const columns = [
    column.accessor("label", {
      header: "Version",
      cell: (cell) => (
        <Group gap={6} wrap="nowrap">
          <Text size="sm" ff="monospace" title={cell.row.original.version}>{cell.getValue()}</Text>
          {cell.row.original.current === true && <Badge size="xs" variant="light" color="green" tt="none">current file</Badge>}
        </Group>
      ),
    }),
    column.accessor("first", { header: "First launched", cell: (cell) => (cell.getValue() ? at(cell.getValue()!) : "") }),
    column.accessor("launches", { header: "Launches" }),
    column.display({
      id: "actions", header: "",
      cell: (cell) => (
        <Group gap="xs" wrap="nowrap">
          <Button size="compact-xs" variant="subtle" onClick={() => setComparison({ shown: cell.row.original.newest })}>
            Show its file
          </Button>
          {cell.row.original.current !== true && (
            <Button size="compact-xs" variant="subtle" onClick={() => setComparison({ left: cell.row.original.newest, right: null })}>
              Compare with the file now
            </Button>
          )}
        </Group>
      ),
    }),
  ];
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Each version of the mission file a launch ran. An edit never launched is not listed; the file as it is now is
        on the mission page.
      </Text>
      <DataTable rows={history} columns={columns} rowKey={(entry) => entry.version} label="Versions" empty="No launch has run it yet" />
      {comparison && <FileComparison comparison={comparison} />}
    </Stack>
  );
}
