/** A table of rows (TanStack Table on Mantine's table), sortable by any
 * column its header is clicked on. Columns come from `columnsOf<Row>()`.
 *
 * A column's `cell` and `header` functions are called, not made components:
 * what they return is kept from one render to the next though the columns are
 * made anew each time (a cell's checkbox stays the same checkbox). So they must
 * not use hooks; one that needs them returns a component that does. */

import { Box, Table, Text, UnstyledButton } from "@mantine/core";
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

/** A cell's or header's content from its column: its function called with
 * `context` (TanStack's `FlexRender` would make it a component type, new with
 * each render's columns, remounting the cell each time), or the text given. */
function shown<Context>(content: unknown, context: Context): ReactNode {
  return typeof content === "function" ? (content as (context: Context) => ReactNode)(context) : (content as ReactNode) ?? null;
}

/** The column helper of a table of `Row`s. */
export function columnsOf<Row extends RowData>() {
  return createColumnHelper<Features, Row>();
}

/** The height a long list or table is capped at, scrolling inside beyond it. */
export const LONG_LIST_HEIGHT = "60vh";

const ARROWS = { asc: " ↑", desc: " ↓" } as const;

export function DataTable<Row extends RowData>({
  rows,
  columns,
  empty = "nothing to show",
  rowKey,
  label,
  maxHeight,
  onHover,
}: {
  rows: Row[];
  columns: Columns<Row>;
  empty?: ReactNode;
  rowKey?: (row: Row) => string;
  label?: string;
  /** The most height the table takes (a CSS length): beyond it its rows scroll inside, its header row
   * staying in view. None: as tall as its rows. */
  maxHeight?: string;
  /** Told the row the pointer is on (null: none). */
  onHover?: (row: Row | null) => void;
}) {
  const table = useTable({ features, columns, data: rows, ...(rowKey ? { getRowId: rowKey } : {}) });
  if (rows.length === 0) {
    return (
      <Text size="sm" c="dimmed" py="sm">
        {empty}
      </Text>
    );
  }
  const body = (
      <Table striped highlightOnHover verticalSpacing="xs" aria-label={label} miw={600} stickyHeader={maxHeight !== undefined}>
        <Table.Thead>
          {table.getHeaderGroups().map((group) => (
            <Table.Tr key={group.id}>
              {group.headers.map((header) => {
                const sorted = header.column.getIsSorted();
                return (
                  <Table.Th key={header.id} aria-sort={sorted ? (sorted === "asc" ? "ascending" : "descending") : undefined}>
                    {header.column.getCanSort() ? (
                      <UnstyledButton fw={600} fz="sm" onClick={header.column.getToggleSortingHandler()}>
                        {shown(header.column.columnDef.header, header.getContext())}
                        {sorted ? ARROWS[sorted] : ""}
                      </UnstyledButton>
                    ) : (
                      shown(header.column.columnDef.header, header.getContext())
                    )}
                  </Table.Th>
                );
              })}
            </Table.Tr>
          ))}
        </Table.Thead>
        <Table.Tbody>
          {table.getRowModel().rows.map((row) => (
            <Table.Tr key={row.id} onMouseEnter={onHover && (() => onHover(row.original))} onMouseLeave={onHover && (() => onHover(null))}>
              {row.getAllCells().map((cell) => (
                <Table.Td key={cell.id}>
                  {shown(cell.column.columnDef.cell, cell.getContext())}
                </Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
  );
  // One box scrolls both ways when the height is capped, so the sticky header sticks to it.
  return maxHeight === undefined ? <Table.ScrollContainer minWidth={600}>{body}</Table.ScrollContainer>
    : <Box mah={maxHeight} style={{ overflow: "auto" }}>{body}</Box>;
}
