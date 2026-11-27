/** A table of rows (TanStack Table on Mantine's table), sortable by any
 * column its header is clicked on. Columns come from `columnsOf<Row>()`. */

import { Table, Text, UnstyledButton } from "@mantine/core";
import {
  type ColumnDef,
  type RowData,
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import type { ReactNode } from "react";

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, basic: sortFn_basic, datetime: sortFn_datetime },
});

type Features = typeof features;
// Each column has its own value type, and ColumnDef is invariant in it, so a
// list of columns holds any (as TanStack Table's own docs type it).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Columns<Row extends RowData> = ColumnDef<Features, Row, any>[];

/** The column helper of a table of `Row`s. */
export function columnsOf<Row extends RowData>() {
  return createColumnHelper<Features, Row>();
}

const ARROWS = { asc: " ↑", desc: " ↓" } as const;

export function DataTable<Row extends RowData>({
  rows,
  columns,
  empty = "nothing to show",
  rowKey,
  label,
}: {
  rows: Row[];
  columns: Columns<Row>;
  empty?: ReactNode;
  rowKey?: (row: Row) => string;
  label?: string;
}) {
  const table = useTable({ features, columns, data: rows, ...(rowKey ? { getRowId: rowKey } : {}) });
  if (rows.length === 0) {
    return (
      <Text size="sm" c="dimmed" py="sm">
        {empty}
      </Text>
    );
  }
  return (
    <Table.ScrollContainer minWidth={600}>
      <Table striped highlightOnHover verticalSpacing="xs" aria-label={label}>
        <Table.Thead>
          {table.getHeaderGroups().map((group) => (
            <Table.Tr key={group.id}>
              {group.headers.map((header) => {
                const sorted = header.column.getIsSorted();
                return (
                  <Table.Th key={header.id} aria-sort={sorted ? (sorted === "asc" ? "ascending" : "descending") : undefined}>
                    {header.column.getCanSort() ? (
                      <UnstyledButton fw={600} fz="sm" onClick={header.column.getToggleSortingHandler()}>
                        <table.FlexRender header={header} />
                        {sorted ? ARROWS[sorted] : ""}
                      </UnstyledButton>
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </Table.Th>
                );
              })}
            </Table.Tr>
          ))}
        </Table.Thead>
        <Table.Tbody>
          {table.getRowModel().rows.map((row) => (
            <Table.Tr key={row.id}>
              {row.getAllCells().map((cell) => (
                <Table.Td key={cell.id}>
                  <table.FlexRender cell={cell} />
                </Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}
