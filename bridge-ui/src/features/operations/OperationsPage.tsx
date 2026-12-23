/** The bridge's operations, newest first (of one mission, on its page),
 * and one operation's page. */

import { Button, Stack, Text, Title, Tooltip } from "@mantine/core";

import { type Operation, usePaged } from "../../api/hooks";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { ago, at } from "../../ui/format";
import { AnchorLink, BackLink } from "../../ui/links";
import { StateBadge } from "../../ui/StateBadge";
import { followedAt } from "./describe";
import {
  FollowLink, OperationPanel, RUNNING_REFRESH_MS, } from "./OperationPanel";
import { launchPage } from "../home/pages";

const column = columnsOf<Operation>();
const columns = [
  column.accessor("operation", {
    header: "Operation",
    cell: (cell) => (
      <AnchorLink to="/operations/$operation" params={{ operation: cell.getValue() }} ff="monospace" size="sm">
        {cell.getValue()}
      </AnchorLink>
    ),
  }),
  column.accessor("kind", { header: "Kind" }),
  column.accessor((row) => row.mission ?? "", {
    id: "mission",
    header: "Mission",
    cell: (cell) =>
      cell.getValue() ? (
        <AnchorLink {...launchPage(cell.getValue())} ff="monospace" size="sm">
          {cell.getValue()}
        </AnchorLink>
      ) : (
        ""
      ),
  }),
  column.accessor("state", { header: "State", cell: (cell) => <StateBadge state={cell.getValue()} />,
  }),
  column.display({
    id: "open",
    header: "Open",
    // Where what it acted on is followed: its experiment, else its mission.
    cell: (cell) => {
      const [at] = followedAt(cell.row.original);
      return at ? <FollowLink at={at} size="compact-xs" /> : "";
    } }),
  column.accessor("created", {
    header: "Started",
    sortFn: "datetime",
    cell: (cell) => (
      <Tooltip label={at(cell.getValue())}>
        <Text size="sm">{ago(cell.getValue())}</Text>
      </Tooltip>
    ),
  }),
];

/** The operations (of `mission`, when given), refreshed while one runs. */
export function OperationsTable({ mission }: { mission?: string }) {
  const operations = usePaged("/api/v1/operations", { params: { query: mission ? { mission } : {} } }, {
    refetchInterval: RUNNING_REFRESH_MS * 5,
  });
  if (operations.error) return <ErrorPanel error={operations.error} />;
  return (
    <Stack>
      <DataTable
        rows={operations.items}
        columns={columns}
        rowKey={(row) => row.operation}
        label="Action history"
        empty={operations.isPending ? "reading the operations…" : "no operations yet"}
      />
      {operations.hasNextPage && (
        <Button variant="light" onClick={operations.more} loading={operations.isFetchingNextPage} w="fit-content">
          More
        </Button>
      )}
    </Stack>
  );
}

export function OperationsPage() {
  return (
    <Stack>
      <Title order={3}>Action history</Title>
      <Text size="sm" c="dimmed">
        What the control room did and is doing: each action as it was confirmed, its log and how it ended.
      </Text>
      <OperationsTable />
    </Stack>
  );
}

export function OperationPage({ operation }: { operation: string }) {
  return (
    <Stack>
      <BackLink to="/operations" parentNamed>Back to action history</BackLink>
      <Title order={3} ff="monospace">
        {operation}
      </Title>
      <OperationPanel operation={operation} />
    </Stack>
  );
}
