/** Two experiments' recorded data side by side (typically two analysed
 * checkpoints): a value both recorded, at an iteration both recorded it,
 * drawn for A and B on one scale, with A − B; two tables joined row by row. */

import { Group, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, Title } from "@mantine/core";
import { useMemo, useState } from "react";

import { useStream } from "../../api/hooks";
import { streamUrl } from "../../api/stream";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import {
  difference, differenceSummary, joinTables, sharedFiles, sharedNames, sharedRange, symmetricRange, type ExperimentRef,
} from "./compare";
import { TensorChart, TensorControlsInput, NO_CONTROLS, SHOWN_ROWS, useDataFile, type DataValue } from "./DataViews";
import type { NdArray } from "./npy";
import type { DataTable } from "./table";
import { foldSaved, suggestedView, VIEW_LABELS, viewsFor, type DataSaved, type View } from "./views";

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
      <AnchorLink to="/missions/$mission/experiments/$" params={{ mission: side.mission, _splat: side.experiment }} size="sm" ff="monospace">
        {side.mission} · {side.experiment}
      </AnchorLink>
    </Group>
  );
}

export default function DataComparisonPage({ a, b }: { a: ExperimentRef | null; b: ExperimentRef | null }) {
  if (!a || !b) {
    return (
      <Text size="sm" c="dimmed">
        Compare two experiments' recorded data: mark two results in a mission's checkpoint grid.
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
            ? <PairView key={`${pair[0].path}|${pair[1].path}`} a={a} b={b} pair={pair} />
            : <Text size="sm" c="dimmed">They recorded {name} at no iteration in common.</Text>}
        </>
      )}
    </Stack>
  );
}

function PairView({ a, b, pair }: { a: ExperimentRef; b: ExperimentRef; pair: [DataSaved, DataSaved] }) {
  const readA = useDataFile(a.mission, a.experiment, pair[0]);
  const readB = useDataFile(b.mission, b.experiment, pair[1]);
  const failed = [readA, readB].flatMap((read, index) => {
    const why = read.error?.message ?? read.problem;
    return why ? [`${"AB"[index]}: ${why}`] : [];
  });
  if (failed.length > 0) return <Stack gap={2}>{failed.map((why) => <Text key={why} size="sm" c="red">{why}</Text>)}</Stack>;
  if (!readA.value || !readB.value) return <Text size="sm" c="dimmed">reading both files…</Text>;
  return <ValuesCompared a={readA.value} b={readB.value} file={pair[0]} />;
}

function ValuesCompared({ a, b, file }: { a: DataValue; b: DataValue; file: DataSaved }) {
  if (a.kind === "tensor" && b.kind === "tensor") return <TensorsCompared a={a.tensor} b={b.tensor} file={file} />;
  if (a.kind === "table" && b.kind === "table") return <TablesCompared a={a.table} b={b.table} />;
  return <Text size="sm" c="dimmed">A's is {a.kind === "tensor" ? "a tensor" : "a table"} and B's is not: they are not compared.</Text>;
}

function TensorsCompared({ a, b, file }: { a: NdArray; b: NdArray; file: DataSaved }) {
  const shown = { ...file, shape: a.shape };
  const views: View[] = viewsFor(shown).filter((view) => view !== "table");
  const [chosen, setChosen] = useState<View | null>(null);
  const view = chosen && views.includes(chosen) ? chosen : suggestedView(shown) === "table" ? "histogram" : suggestedView(shown);
  const [controls, setControls] = useState(NO_CONTROLS);
  const diff = useMemo(() => difference(a, b), [a, b]);
  const scale = useMemo(() => sharedRange(a, b), [a, b]);
  const centred = useMemo(() => (diff ? symmetricRange(diff) : null), [diff]);
  const summary = useMemo(() => (diff ? differenceSummary(diff) : null), [diff]);
  // The difference of two images is drawn as a heatmap: its sign matters.
  const diffView: View = view === "image" ? "heatmap" : view;
  return (
    <Stack gap="xs">
      <Group gap="sm">
        <SegmentedControl size="xs" aria-label="Drawn as" value={view} onChange={(value) => setChosen(value as View)}
          data={views.map((option) => ({ value: option, label: VIEW_LABELS[option] }))} />
        <Text size="xs" c="dimmed" ff="monospace">
          A [{a.shape.join(" × ")}] {a.dtype} · B [{b.shape.join(" × ")}] {b.dtype}
        </Text>
      </Group>
      {summary ? (
        <Text size="sm" aria-label="Difference">
          {summary.differing === 0 && summary.nonfinite === 0
            ? "A and B are equal."
            : `max |A − B| ${valueText(summary.maxAbs)}, mean ${valueText(summary.meanAbs)}; ${summary.differing} of ${a.values.length} elements differ`
              + (summary.nonfinite ? `, ${summary.nonfinite} not finite on a side` : "")}
        </Text>
      ) : (
        <Text size="sm" c="dimmed">Their shapes differ: no difference is drawn.</Text>
      )}
      <TensorControlsInput shape={a.shape} view={view} controls={controls} onChange={setControls} />
      <SimpleGrid cols={{ base: 1, md: diff ? 3 : 2 }}>
        <Stack gap={4}><Text fw={700}>A</Text><TensorChart array={a} view={view} label="A" controls={controls} over={scale} /></Stack>
        <Stack gap={4}><Text fw={700}>B</Text><TensorChart array={b} view={view} label="B" controls={controls} over={scale} /></Stack>
        {diff && (
          <Stack gap={4}><Text fw={700}>A − B</Text>
            <TensorChart array={diff} view={diffView} label="A − B" controls={controls} over={view === "histogram" ? null : centred} /></Stack>
        )}
      </SimpleGrid>
    </Stack>
  );
}

function TablesCompared({ a, b }: { a: DataTable; b: DataTable }) {
  const joined = useMemo(() => joinTables(a, b), [a, b]);
  return (
    <Stack gap={4}>
      <Text size="xs" c="dimmed">
        Rows matched by {joined.keyColumn === null ? "row number" : <Text span ff="monospace" inherit>{joined.keyColumn}</Text>}
        {joined.onlyA.length > 0 && `; only A has ${joined.onlyA.join(", ")}`}
        {joined.onlyB.length > 0 && `; only B has ${joined.onlyB.join(", ")}`}
      </Text>
      <Table.ScrollContainer minWidth={0} maxHeight={600}>
        <Table striped withTableBorder fz="xs" aria-label="Tables compared">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{joined.keyColumn ?? "row"}</Table.Th>
              {joined.columns.flatMap((column) => [
                <Table.Th key={`${column.name}:A`}>{column.name} A</Table.Th>,
                <Table.Th key={`${column.name}:B`}>{column.name} B</Table.Th>,
                ...(column.numeric ? [<Table.Th key={`${column.name}:d`}>{column.name} A − B</Table.Th>] : []),
              ])}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {joined.rows.slice(0, SHOWN_ROWS).map((row) => (
              <Table.Tr key={row.key}>
                <Table.Td>{row.key}</Table.Td>
                {joined.columns.flatMap((column, index) => [
                  <Table.Td key={`${column.name}:A`}>{row.a[index] ?? "—"}</Table.Td>,
                  <Table.Td key={`${column.name}:B`}>{row.b[index] ?? "—"}</Table.Td>,
                  ...(column.numeric ? [<Table.Td key={`${column.name}:d`}>{row.differences[index] == null ? "—" : valueText(row.differences[index])}</Table.Td>] : []),
                ])}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {joined.rows.length > SHOWN_ROWS && <Text size="xs" c="dimmed">the first {SHOWN_ROWS} of {joined.rows.length} rows</Text>}
    </Stack>
  );
}
