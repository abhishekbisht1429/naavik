/** What an analysis recorded: the tree of its values along its batches (`RecordedTree`), and below it charts of them
 * batch by batch: a leaf clicked adds its own (clicked again, it goes), "Add chart" places any fields along the batch
 * (`ChartEditor`, the results page's). Under a chart is how each value on it is combined over the batches, and the result. */

import { ActionIcon, Box, Button, Group, Stack, Text, Title } from "@mantine/core";
import { IconPencil, IconPlus, IconX } from "@tabler/icons-react";
import { useMemo, useState } from "react";

import { type AnalysisQuantity, useAnalysis } from "../../api/analysis";
import { useDomain, useDomainPost } from "../../api/hooks";
import type { ChartField } from "../../api/presentation";
import { ChartFigure } from "../../ui/figures";
import { settingText } from "../../ui/format";
import { useKept } from "../../ui/kept";
import { ALONG_BATCHES, type ChartEncoding, chartTitle, figureSlots, SLOT_NAMES } from "../launches/chartEncoding";
import { ChartEditor } from "../launches/ChartEditor";
import { CombineControl } from "../launches/CombineControl";
import { REFRESH_MS } from "../launches/launchStates";
import { type ChartChoices, SpreadAs, treatedIn, Treatments } from "../launches/ResultsSections";
import { ValueAlongIterations } from "../sessionData/DataViews";
import { type DataSaved, recordedNames } from "../sessionData/views";
import { CombinedResult, type OneAnalysis } from "./CombinedResult";
import { RecordedTree } from "./RecordedTree";

const NO_CHOICES: ChartChoices = { held: {}, averaged: [], bins: null };
const NAMES: ReadonlyMap<string, string> = new Map();

/** A chart on the page: a leaf's own (`leaf`), or one of the fields placed (`encoding`). */
interface Shown {
  id: string;
  leaf: string | null;
  encoding: ChartEncoding | null;
  choices: ChartChoices;
}

/** The value `name` as a measure on offer: itself, or an entry of the family it is of. */
function measureOf(name: string, fields: readonly ChartField[]): { quantity: string; entry: string | null } | null {
  const measures = fields.filter((field) => field.kind === "measure");
  if (measures.some((field) => field.name === name && field.of === "value")) return { quantity: name, entry: null };
  for (const field of measures) {
    const entry = field.of === "entries" && name.startsWith(`${field.name}/`) ? name.slice(field.name.length + 1) : null;
    if (entry !== null && (field.values as unknown[]).includes(entry)) return { quantity: field.name, entry };
  }
  return null;
}

export function RecordedPanel({ mission, experiment, name, saved, active, total, now, status }: {
  mission: string; experiment: string;
  /** What the tree's root is called. */
  name: string;
  saved: DataSaved[]; active: boolean;
  /** How many batches it goes through (null: not said), the one it is at while it runs, and how it stands. */
  total: number | null; now: number | null; status: string;
}) {
  const of = { params: { query: { mission, experiment } } };
  const again = { refetchInterval: active ? REFRESH_MS : (false as const), retry: false };
  const recorded = useDomain("/api/v1/presentation/experiment/quantities", of, again);
  const offered = useDomain("/api/v1/presentation/experiment/chart-fields", of, again);
  const query: OneAnalysis = { mission, experiment };
  const combined = useDomain("/api/v1/presentation/experiment/combine", of, again);
  const [charts, setCharts] = useKept<Shown[]>(`batch-charts:${mission}/${experiment}`, []);
  const [adding, setAdding] = useState(false);
  const chosen = useMemo(() => new Set(charts.flatMap((each) => (each.leaf === null ? [] : [each.leaf]))), [charts]);
  const files = useMemo(() => recordedNames(saved), [saved]);
  if (recorded.data === undefined) {
    return <Text size="sm" c="dimmed">{!recorded.error ? "Reading what it recorded…"
      : recorded.error.code === "not_found" ? "Nothing recorded yet." : `What it recorded could not be read: ${recorded.error.message}`}</Text>;
  }
  if (recorded.data.length === 0) return <Text size="sm" c="dimmed">Nothing recorded yet.</Text>;
  const fields = offered.data?.fields;
  const combining: Combining = { quantities: combined.data, error: combined.error?.message ?? null };
  const change = (id: string, next: Partial<Shown>) => setCharts((before) => before.map((each) => (each.id === id ? { ...each, ...next } : each)));
  const remove = (id: string) => setCharts((before) => before.filter((each) => each.id !== id));
  const toggle = (leaf: string) => setCharts((before) => (before.some((each) => each.leaf === leaf)
    ? before.filter((each) => each.leaf !== leaf) : [...before, { id: `leaf:${leaf}`, leaf, encoding: null, choices: NO_CHOICES }]));
  return (
    <Stack gap="md">
      <RecordedTree name={name} recorded={recorded.data} total={total} now={now} status={status} keptAs={`${mission}/${experiment}`}
        chosen={chosen} onLeaf={toggle} />
      <Group justify="space-between">
        <Title order={5}>Charts</Title>
        <Button size="xs" leftSection={<IconPlus size={14} />} disabled={!fields} onClick={() => setAdding(true)}>Add chart</Button>
      </Group>
      {offered.error && <Text size="sm" c="red">What can be charted could not be read: {offered.error.message}</Text>}
      {charts.length === 0 && <Text size="sm" c="dimmed">No charts yet: click a value on the tree, or Add chart.</Text>}
      {charts.map((chart) => {
        const data = chart.leaf === null ? undefined : files.find((each) => each.name === chart.leaf);
        const measure = chart.leaf !== null && !data && fields ? measureOf(chart.leaf, fields) : null;
        const encoding = chart.encoding ?? (measure && { x: { coordinate: ALONG_BATCHES.place }, y: { measure } });
        const common = { query, active, combining, onRemove: () => remove(chart.id) };
        if (data) {
          return (
            <Card key={chart.id} title={`${data.name} by batch`} {...common} values={recorded.data!.some((each) => each.name === data.name && each.kind === "picture") ? [] : [{ quantity: data.name }]}>
              <ValueAlongIterations mission={mission} experiment={experiment} name={data.name} files={data.files} saved={saved} live={active} />
            </Card>
          );
        }
        if (!encoding || !fields) {
          return (
            <Card key={chart.id} title={chart.leaf ?? "chart"} {...common}>
              <Text size="sm" c="dimmed">{fields ? "It has no value to chart by batch." : "Reading what can be charted…"}</Text>
            </Card>
          );
        }
        return <BatchChart key={chart.id} mission={mission} experiment={experiment} fields={fields} encoding={encoding} choices={chart.choices} {...common}
          onChoices={(choices) => change(chart.id, { choices })}
          onEncoding={(next) => change(chart.id, { id: `edited-${Date.now()}`, leaf: null, encoding: next, choices: NO_CHOICES })} />;
      })}
      {adding && fields && (
        <ChartEditor opened title="Add chart" done="Add" fields={fields} quantities={[]} names={NAMES} space={ALONG_BATCHES} initial={{}}
          onClose={() => setAdding(false)} onDone={(encoding) => {
            setCharts((before) => [...before, { id: `added-${Date.now()}`, leaf: null, encoding, choices: NO_CHOICES }]);
            setAdding(false);
          }} />
      )}
    </Stack>
  );
}

/** How the run's values are combined over its batches (undefined: being read), or why that could not be read. */
interface Combining { quantities: readonly AnalysisQuantity[] | undefined; error: string | null }
/** A value on a chart: a quantity, or one entry of it. */
interface OnChart { quantity: string; entry?: string | null }

/** How `value` is combined over the batches, and the result; where that is not known, why. */
function CombinedOverBatches({ value, named, combining: { quantities, error }, query, active }: {
  value: OnChart; named: boolean; combining: Combining; query: OneAnalysis; active: boolean;
}) {
  const quantity = quantities?.find((each) => each.name === value.quantity);
  if (!quantity) {
    return error !== null ? <Text size="xs" c="red">How {value.quantity} is combined over batches could not be read: {error}</Text>
      // A value first recorded since they were read is there at the next reading.
      : <Text size="xs" c="dimmed">{quantities === undefined || active ? `Reading how ${value.quantity} is combined over batches…` : `${value.quantity} cannot be combined over batches.`}</Text>;
  }
  return (
    <Stack gap={4}>
      <CombineControl quantity={quantity} weights={quantities!.filter((each) => each.kind === "scalar").map((each) => each.name)} labelled={named ? "named" : true} />
      <CombinedResult quantity={quantity} entry={value.entry} query={query} active={active} />
    </Stack>
  );
}

/** A chart's frame: its title, and under it how each of its `values` is combined over the batches. */
function Card({ title, values = [], combining, query, active, onEdit, onRemove, children }: {
  title: string; values?: readonly OnChart[]; combining: Combining; query: OneAnalysis; active: boolean;
  onEdit?: () => void; onRemove: () => void; children: React.ReactNode;
}) {
  return (
    <Box role="region" aria-label={title} p="sm" style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8, minWidth: 0 }}>
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap">
          <Text fw={600} size="sm" style={{ overflowWrap: "anywhere" }}>{title}</Text>
          <Group gap={4} wrap="nowrap">
            {onEdit && <ActionIcon variant="subtle" size="sm" aria-label={`Edit ${title}`} onClick={onEdit}><IconPencil size={16} /></ActionIcon>}
            <ActionIcon variant="subtle" size="sm" aria-label={`Remove ${title}`} onClick={onRemove}><IconX size={16} /></ActionIcon>
          </Group>
        </Group>
        {children}
        {values.map((value) => (
          <CombinedOverBatches key={`${value.quantity}/${value.entry ?? ""}`} value={value} named={values.length > 1} combining={combining} query={query} active={active} />
        ))}
      </Stack>
    </Box>
  );
}

/** The chart `encoding` makes of the session's numbers, a value per batch, as recorded. */
function BatchChart({ mission, experiment, fields, encoding, choices, onChoices, onEncoding, active, ...card }: {
  mission: string; experiment: string; fields: ChartField[]; encoding: ChartEncoding; choices: ChartChoices;
  onChoices: (next: ChartChoices) => void; onEncoding: (next: ChartEncoding) => void;
  combining: Combining; query: OneAnalysis; active: boolean; onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const check = useDomainPost("/api/v1/presentation/chart-check", { fields: { fields }, placed: encoding });
  const checked = check.data;
  const chart = useAnalysis("/api/v1/presentation/experiment/chart", { params: { query: { mission, experiment } } }, {
    running: active, enabled: checked?.complete === true,
    body: { measures: checked?.measures.map(({ name: _name, ...measure }) => measure) ?? [], keep: checked?.keep ?? [], held: choices.held,
      bins: checked?.form === "spread" ? choices.bins : null },
  });
  const title = chartTitle(encoding, NAMES);
  const measures = SLOT_NAMES.flatMap((slot) => (encoding[slot]?.measure ? [encoding[slot]!.measure!] : []));
  const values = measures.filter(({ quantity, entry }, index) =>
    measures.findIndex((each) => each.quantity === quantity && (each.entry ?? null) === (entry ?? null)) === index);
  const treated = treatedIn(chart.data?.coordinates ?? []);
  return (
    <Card title={title} {...card} active={active} values={values} onEdit={() => setEditing(true)}>
      {(treated.length > 0 || checked?.form === "spread") && (
        <Group gap="sm">
          {checked?.form === "spread" && <SpreadAs label={title} bins={choices.bins} onBins={(bins) => onChoices({ ...choices, bins })} />}
          <Treatments treated={treated} choices={choices} onChoices={onChoices} names={NAMES} said={(_, value) => settingText(value)} />
        </Group>
      )}
      {check.error || chart.error ? <Text size="sm" c="red">This chart cannot be drawn: {(check.error ?? chart.error)!.message}</Text>
        : checked && !checked.complete ? <Text size="sm" c="dimmed">Not a chart yet: {checked.reason}.</Text>
        : !chart.data || !checked ? <Text size="sm" c="dimmed">Reading its values…</Text>
        : <ChartFigure chart={chart.data} form={checked.form!} slots={figureSlots(encoding)} label={title}
            drawnAs={checked.form === "lines" ? "lines" : undefined} />}
      {editing && (
        <ChartEditor opened title="Edit chart" done="Apply" fields={fields} quantities={[]} names={NAMES} space={ALONG_BATCHES} initial={encoding}
          onClose={() => setEditing(false)} onDone={(next) => { onEncoding(next); setEditing(false); }} />
      )}
    </Card>
  );
}
