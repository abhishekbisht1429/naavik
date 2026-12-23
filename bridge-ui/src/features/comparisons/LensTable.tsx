/** A lens's table: what is compared down the side, a column per group of the same configuration (its experiments
 * under its name, each a link to its page), the first column kept in view while the rest scroll. */

import { Badge, Group, Table, Text } from "@mantine/core";
import type { ReactNode } from "react";

import { AnchorLink } from "../../ui/links";
import { runPage } from "../home/pages";
import { experimentParts, type LensColumn } from "./lenses";

export interface LensCell {
  text: string;
  /** Each value its experiments say, when they do not agree. */
  varies?: string[];
  /** What is said beside it (where it comes from; `default`). */
  mark?: string;
  title?: string;
}

export interface LensRow {
  key: string;
  name: ReactNode;
  cells: LensCell[];
}

export interface LensSection {
  title: string | null;
  rows: LensRow[];
}

/** How many of a column's experiments are named in its heading before the rest are counted. */
const NAMED = 3;

/** The most letters of a value written in a cell: a longer one (a checkpoint's path) is written by its end, where
 * paths differ, the whole its tooltip. */
const LONGEST = 44;

/** `text` as a cell writes it, and the whole of it when that is not all. */
export function cellText(text: string): { shown: string; whole?: string } {
  return text.length <= LONGEST ? { shown: text } : { shown: `…${text.slice(-(LONGEST - 1))}`, whole: text };
}

const KEPT = { position: "sticky", left: 0, background: "var(--mantine-color-body)", zIndex: 1 } as const;

function Heading({ column }: { column: LensColumn }) {
  const named = column.experiments.slice(0, NAMED);
  return (
    <Table.Th aria-label={`${column.name}: ${column.experiments.length} experiment${column.experiments.length === 1 ? "" : "s"}`}>
      <Text size="sm" fw={700}>{column.name} <Text span size="xs" c="dimmed" fw={400}>× {column.experiments.length}</Text></Text>
      {named.map((experiment) => {
        const { launch, name } = experimentParts(experiment);
        return (
          <AnchorLink key={experiment} {...runPage(launch, name)} size="xs" ff="monospace" display="block" title={`${launch}/${name}`}>
            {name}
          </AnchorLink>
        );
      })}
      {column.experiments.length > named.length && (
        <Text size="xs" c="dimmed" title={column.experiments.slice(NAMED).map((experiment) => experimentParts(experiment).name).join("\n")}>
          +{column.experiments.length - named.length} more
        </Text>
      )}
    </Table.Th>
  );
}

export function LensTable({ label, columns, sections }: { label: string; columns: readonly LensColumn[]; sections: readonly LensSection[] }) {
  return (
    <Table.ScrollContainer minWidth={320 + 180 * columns.length}>
      <Table aria-label={label} verticalSpacing={4} highlightOnHover withColumnBorders>
        <Table.Thead>
          <Table.Tr>
            <Table.Th style={KEPT} />
            {columns.map((column) => <Heading key={column.name} column={column} />)}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {sections.flatMap((section) => [
            ...(section.title === null ? [] : [(
              <Table.Tr key={`section:${section.title}`}>
                <Table.Th colSpan={columns.length + 1} style={{ ...KEPT, textTransform: "uppercase", fontSize: 11, letterSpacing: 0.6 }}>
                  {section.title}
                </Table.Th>
              </Table.Tr>
            )]),
            ...section.rows.map((row) => (
              <Table.Tr key={`${section.title}:${row.key}`} aria-label={row.key}>
                <Table.Td style={KEPT}>{row.name}</Table.Td>
                {row.cells.map((cell, at) => {
                  const { shown, whole } = cellText(cell.text);
                  const said = [whole, cell.varies?.length ? cell.varies.join("\n") : cell.title].filter(Boolean).join("\n");
                  return (
                    <Table.Td key={columns[at]?.name ?? at} title={said || undefined}>
                      <Group gap={6} wrap="nowrap">
                        <Text size="sm" ff="monospace" c={cell.varies?.length ? "dimmed" : undefined} style={{ overflowWrap: "anywhere" }}>{shown}</Text>
                        {cell.mark && <Badge size="xs" variant="light" color="gray" style={{ flex: "none" }}>{cell.mark}</Badge>}
                      </Group>
                    </Table.Td>
                  );
                })}
              </Table.Tr>
            )),
          ])}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}
