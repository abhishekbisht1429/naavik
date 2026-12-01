/** The run registry, newest first; pick two runs to compare them. */

import { Alert, Button, Checkbox, Group, Stack, Text, Title, Tooltip } from "@mantine/core";
import { useState } from "react";

import { usePaged } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { StateBadge } from "../../ui/StateBadge";
import { StarToggle, TagBadges } from "../annotations/Annotations";
import { comparisonSearch } from "../comparisons/search";
import { OperationAction } from "../operations/OperationAction";

type Run = Model<"RunSummary">;

/** The runs picked to compare: at most two, the earliest picked dropped. */
export function pick(picked: string[], run: string): string[] {
  return picked.includes(run) ? picked.filter((id) => id !== run) : [...picked, run].slice(-2);
}

function runColumns(picked: string[], toggle: (run: string) => void) {
  const column = columnsOf<Run>();
  return [
    column.display({
      id: "pick",
      header: "",
      cell: (cell) => (
        <Checkbox
          aria-label={`compare ${cell.row.original.run_id}`}
          checked={picked.includes(cell.row.original.run_id)}
          onChange={() => toggle(cell.row.original.run_id)}
        />
      ),
    }),
    column.display({ id: "star", header: "", cell: (cell) => <StarToggle target={{ run: cell.row.original.run_id }} /> }),
    column.accessor("run_id", {
      header: "Run",
      cell: (cell) => (
        <AnchorLink to="/runs/$run" params={{ run: cell.getValue() }} ff="monospace" size="sm">
          {cell.getValue()}
        </AnchorLink>
      ),
    }),
    column.display({ id: "tags", header: "Tags", cell: (cell) => <TagBadges target={{ run: cell.row.original.run_id }} /> }),
    column.accessor("started", {
      header: "Started",
      sortFn: "datetime",
      cell: (cell) => (
        <Tooltip label={at(cell.getValue())}>
          <Text size="sm">{ago(cell.getValue())}</Text>
        </Tooltip>
      ),
    }),
    column.accessor((run) => run.host ?? "", { id: "host", header: "Host" }),
    column.accessor("state", { header: "State", cell: (cell) => <StateBadge state={cell.getValue()} /> }),
  ];
}

export function RunsPage() {
  const runs = usePaged("/api/v1/runs", {});
  // The runs going now, again above all of them.
  const running = usePaged("/api/v1/runs", { params: { query: { state: "running" } } });
  const [picked, setPicked] = useState<string[]>([]);
  const columns = runColumns(picked, (run) => setPicked((current) => pick(current, run)));
  const first = runs.pages[0];
  const [left, right] = picked;
  return (
    <Stack>
      <Group justify="space-between">
        <Title order={3}>Run records</Title>
        <Group>
          <OperationAction kind="sync" request={{}} label="Sync" />
          <Text size="sm" c="dimmed">
            {picked.length < 2 ? "pick two runs to compare them" : `${left} with ${right}`}
          </Text>
          <ButtonLink
            to="/runs/$left/diff/$right"
            params={{ left: left ?? "", right: right ?? "" }}
            disabled={picked.length < 2}
            variant="light"
          >
            Compare
          </ButtonLink>
          <ButtonLink to="/comparisons" search={comparisonSearch({ run: picked })} disabled={picked.length === 0} variant="light">
            Compare sessions
          </ButtonLink>
        </Group>
      </Group>
      {first && (
        <Text size="xs" c="dimmed" ff="monospace">
          {first.registry}
        </Text>
      )}
      {first?.problems.map((problem) => (
        <Alert key={problem} color="yellow">
          {problem}
        </Alert>
      ))}
      {running.items.length > 0 && (
        <Stack gap={4}>
          <Title order={5}>In progress</Title>
          <DataTable rows={running.items} columns={columns} rowKey={(run) => run.run_id} label="In progress" empty="" />
          {running.hasNextPage && (
            <Button variant="light" size="xs" onClick={running.more} loading={running.isFetchingNextPage} w="fit-content">
              More in progress
            </Button>
          )}
          <Title order={5} mt="sm">
            All runs
          </Title>
        </Stack>
      )}
      {runs.error ? (
        <ErrorPanel error={runs.error} />
      ) : (
        <DataTable
          rows={runs.items}
          columns={columns}
          rowKey={(run) => run.run_id}
          label="Runs"
          empty={runs.isPending ? "reading the registry…" : "no runs recorded yet"}
        />
      )}
      {runs.hasNextPage && (
        <Button variant="light" onClick={runs.more} loading={runs.isFetchingNextPage} w="fit-content">
          More
        </Button>
      )}
    </Stack>
  );
}
