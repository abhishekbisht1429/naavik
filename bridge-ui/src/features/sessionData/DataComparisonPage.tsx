/** Two experiments' recorded data side by side (typically two analysed
 * checkpoints): a value both recorded, at an iteration both recorded it,
 * drawn for A and B on one scale, with A − B; two tables joined row by row. */

import { Group, Select, SimpleGrid, Stack, Table, Text, Title } from "@mantine/core";
import { keepPreviousData } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { useDomain, useStream } from "../../api/hooks";
import type { ValuesCompared } from "../../api/presentation";
import { streamUrl } from "../../api/stream";
import { ScatterFigure, ValueFigure } from "../../ui/figures";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { sharedFiles, sharedNames, type ExperimentRef } from "./compare";
import { AS_SUGGESTED, DrawnAs, drawnQuery } from "./DataViews";
import { foldSaved, type DataSaved } from "./views";

const NONE: DataSaved[] = [];

/** The data files an experiment's session wrote, from its events. */
function useSaved(side: ExperimentRef) {
  return useStream(
    streamUrl("/api/v1/missions/{mission}/experiments/{experiment}/events", {
      path: { mission: side.mission, experiment: side.experiment },
      query: { types: "session.data_saved" },
    }),
    foldSaved,
    NONE,
    null,
  );
}

function SideLink({ letter, side }: { letter: string; side: ExperimentRef }) {
  return (
    <Group gap={6} wrap="nowrap">
      <Text fw={700}>{letter}</Text>
      <AnchorLink to="/launches/$launch/experiments/$" params={{ launch: side.mission, _splat: side.experiment }} size="sm" ff="monospace">
        {side.mission} · {side.experiment}
      </AnchorLink>
    </Group>
  );
}

export default function DataComparisonPage({ a, b }: { a: ExperimentRef | null; b: ExperimentRef | null }) {
  if (!a || !b) {
    return (
      <Text size="sm" c="dimmed">
        Compare two experiments' recorded data: mark two results in a launch's checkpoint grid.
      </Text>
    );
  }
  return <Comparison key={JSON.stringify([a, b])} a={a} b={b} />;
}

function Comparison({ a, b }: { a: ExperimentRef; b: ExperimentRef }) {
  const savedA = useSaved(a);
  const savedB = useSaved(b);
  const names = useMemo(() => sharedNames(savedA.state, savedB.state), [savedA.state, savedB.state]);
  const [chosenName, setName] = useState<string | null>(null);
  const name = chosenName !== null && names.shared.includes(chosenName) ? chosenName : names.shared[0];
  const files = useMemo(() => (name ? sharedFiles(savedA.state, savedB.state, name) : []), [savedA.state, savedB.state, name]);
  const [chosenIteration, setIteration] = useState<number | null>(null);
  const pair = files.find(([file]) => file.iteration === chosenIteration) ?? files.at(-1);
  const problem = savedA.error ?? savedB.error;
  return (
    <Stack>
      <Title order={3}>Recorded data compared</Title>
      <Stack gap={2}>
        <SideLink letter="A" side={a} />
        <SideLink letter="B" side={b} />
      </Stack>
      {problem && <Text size="sm" c="red">{problem.message}</Text>}
      {(names.onlyA.length > 0 || names.onlyB.length > 0) && (
        <Text size="xs" c="dimmed">
          {[names.onlyA.length > 0 && `only A recorded ${names.onlyA.join(", ")}`, names.onlyB.length > 0 && `only B recorded ${names.onlyB.join(", ")}`]
            .filter(Boolean).join("; ")}
        </Text>
      )}
      {name === undefined ? (
        <Text size="sm" c="dimmed">{savedA.ended && savedB.ended ? "They recorded no value in common." : "No value recorded in common yet."}</Text>
      ) : (
        <>
          <Group align="flex-end">
            <Select label="Recorded value" size="xs" value={name} allowDeselect={false} miw={220} data={names.shared}
              onChange={(value) => { setName(value); setIteration(null); }} />
            {files.length > 0 && (
              <Select label="Iteration" size="xs" w={140} allowDeselect={false} value={String(pair?.[0].iteration)}
                data={files.map(([file]) => String(file.iteration))} onChange={(value) => setIteration(Number(value))} />
            )}
          </Group>
          {pair
            ? <PairView key={name} a={a} b={b} name={name} iteration={pair[0].iteration} />
            : <Text size="sm" c="dimmed">They recorded {name} at no iteration in common.</Text>}
        </>
      )}
    </Stack>
  );
}

/** One value of A and B at an iteration both recorded it, compared by the
 * bridge (`naavik.presentation`): two tensors drawn on one scale with A − B,
 * two tables matched row by row. */
function PairView({ a, b, name, iteration }: { a: ExperimentRef; b: ExperimentRef; name: string; iteration: number }) {
  const [drawn, setDrawn] = useState(AS_SUGGESTED);
  const { view, at, bins } = drawnQuery(drawn);
  const compared = useDomain("/api/v1/presentation/experiment/values-compared", {
    params: { query: {
      mission: a.mission, experiment: a.experiment, other_mission: b.mission, other_experiment: b.experiment,
      quantity: name, iteration, ...(view ? { view } : {}), at, bins,
    } },
  }, { placeholderData: keepPreviousData });
  return <Loading query={compared}>{(shown) => (shown.table ? <TablesCompared table={shown.table} /> : <TensorsCompared compared={shown} drawn={drawn} onDrawn={setDrawn} />)}</Loading>;
}

function TensorsCompared({ compared, drawn, onDrawn }: {
  compared: ValuesCompared; drawn: typeof AS_SUGGESTED; onDrawn: (drawn: typeof AS_SUGGESTED) => void;
}) {
  const { a, b, difference, summary } = compared;
  if (!a || !b) return null;                  // (two tensors: both are given)
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed" ff="monospace">
        A [{a.shape.join(" × ")}] {a.dtype} · B [{b.shape.join(" × ")}] {b.dtype}
      </Text>
      {summary ? (
        <Text size="sm" aria-label="Difference">
          {summary.differing === 0 && summary.nonfinite === 0
            ? "A and B are equal."
            : `max |A − B| ${valueText(summary.greatest)}, mean ${valueText(summary.mean)}; ${summary.differing} of ${summary.elements} elements differ`
              + (summary.nonfinite ? `, ${summary.nonfinite} not finite on a side` : "")}
        </Text>
      ) : a.scatter ? null : (
        <Text size="sm" c="dimmed">Their shapes differ: no difference is drawn.</Text>
      )}
      <DrawnAs value={a} drawn={drawn} onChange={onDrawn} />
      {a.scatter && b.scatter ? <ScatterFigure scatter={a.scatter} compared={b.scatter} label="A and B" notes={[...a.notes.map((note) => `A: ${note}`), ...b.notes.map((note) => `B: ${note}`)]} /> : <SimpleGrid cols={{ base: 1, md: difference ? 3 : 2 }}>
        <Stack gap={4}><Text fw={700}>A</Text><ValueFigure value={a} label="A" /></Stack>
        <Stack gap={4}><Text fw={700}>B</Text><ValueFigure value={b} label="B" /></Stack>
        {difference && <Stack gap={4}><Text fw={700}>A − B</Text><ValueFigure value={difference} label="A − B" diverging /></Stack>}
      </SimpleGrid>}
    </Stack>
  );
}

function TablesCompared({ table }: { table: NonNullable<ValuesCompared["table"]> }) {
  return (
    <Stack gap={4}>
      <Text size="xs" c="dimmed">
        Rows matched by {table.key_column === null ? "row number" : <Text span ff="monospace" inherit>{table.key_column}</Text>}
        {table.only_a.length > 0 && `; only A has ${table.only_a.join(", ")}`}
        {table.only_b.length > 0 && `; only B has ${table.only_b.join(", ")}`}
      </Text>
      <Table.ScrollContainer minWidth={0} maxHeight={600}>
        <Table striped withTableBorder fz="xs" aria-label="Tables compared">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{table.key_column ?? "row"}</Table.Th>
              {table.columns.flatMap(([name, numeric]) => [
                <Table.Th key={`${name}:A`}>{name} A</Table.Th>,
                <Table.Th key={`${name}:B`}>{name} B</Table.Th>,
                ...(numeric ? [<Table.Th key={`${name}:d`}>{name} A − B</Table.Th>] : []),
              ])}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {table.rows.map(([key, cellsA, cellsB, apart]) => (
              <Table.Tr key={key}>
                <Table.Td>{key}</Table.Td>
                {table.columns.flatMap(([name, numeric], index) => [
                  <Table.Td key={`${name}:A`}>{(cellsA[index] as string | null) ?? "—"}</Table.Td>,
                  <Table.Td key={`${name}:B`}>{(cellsB[index] as string | null) ?? "—"}</Table.Td>,
                  ...(numeric ? [<Table.Td key={`${name}:d`}>{apart[index] == null ? "—" : valueText(apart[index])}</Table.Td>] : []),
                ])}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {table.total_rows > table.rows.length && <Text size="xs" c="dimmed">the first {table.rows.length} of {table.total_rows} rows</Text>}
    </Stack>
  );
}
