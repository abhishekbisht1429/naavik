/** Picking what a chart shows: every field the analyses offer (`/presentation/analysis/chart-fields`), found by
 * name and grouped, put in a slot (across, up, deep, colour) by its slot's button or dragged there; the core
 * says after each pick what the picks make and, for every field and slot, whether it can still make a chart or
 * why not (`/presentation/chart-check`), so a field that cannot go somewhere says why. A measure in a slot is
 * chosen further there: its value of each analysis, every entry or one, its value or its change. */

import { ActionIcon, Box, Button, CloseButton, Group, Modal, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Text, TextInput, Tooltip,
  UnstyledButton } from "@mantine/core";
import { IconArrowsUpDown, IconSearch } from "@tabler/icons-react";
import { type DragEvent, useState } from "react";

import type { AnalysisQuantity, ChartPick } from "../../api/analysis";
import { useDomainPost } from "../../api/hooks";
import type { ChartField } from "../../api/presentation";
import type { ChartSlotName } from "../../ui/figures";
import { chartTitle, type ChartPicks, placedIn, removedFrom, SLOT_LABELS, SLOT_NAMES, swapped, throughTraining } from "./chartPicks";
import { fieldText } from "./ResultsSections";

/** What each form the core names is, in words. */
export const FORM_TEXT: Record<string, string> = {
  spread: "how each analysis's value spreads", against: "values against each other", lines: "lines", categories: "a value per category",
  path: "a path in 3-D", grid: "a grid", surface: "a surface",
};

/** The groups fields are listed in, by what they are. */
const GROUPS: { label: string; of: (field: ChartField) => boolean }[] = [
  { label: "Training", of: (field) => field.kind === "coordinate" && field.of === "place" },
  { label: "Settings", of: (field) => field.kind === "coordinate" && field.of === "setting" },
  { label: "Axes of what was measured", of: (field) => field.kind === "coordinate" && field.of === "entries" },
  { label: "Measured", of: (field) => field.kind === "measure" },
];

const SHORT: Record<ChartSlotName, string> = { x: "x", y: "y", z: "z", colour: "c" };
const DRAGGED = "application/x-naavik-chart-field";

/** A field as a row of the list: a measure with entries is offered twice, keeping them and one at a time. */
interface Row {
  field: ChartField;
  oneValue: boolean;
  name: string;
  hint: string;
}

function rowsOf(field: ChartField): Row[] {
  const axes = field.axes.join(" × ") || "entry";
  if (field.kind === "coordinate") {
    const hint = field.of === "place" ? "where each checkpoint is along training"
      : `${field.values.length} values${field.ordered ? "" : ", told apart"}`;
    return [{ field, oneValue: false, name: field.name, hint }];
  }
  if (field.of !== "entries") return [{ field, oneValue: false, name: field.name, hint: "a value per analysis" }];
  return [
    { field, oneValue: false, name: `${field.name} · each ${axes}`, hint: `a value per ${axes}: the ${axes} a coordinate too` },
    { field, oneValue: true, name: `${field.name} · one ${axes}`, hint: `one value per analysis: one ${axes}, or how far it changed` },
  ];
}

/** The pick a row stands for: a measure one at a time is an entry not picked yet (as the core offers it). */
function pickOf(row: Row, picks: ChartPicks): ChartPick {
  const { field } = row;
  if (field.kind === "coordinate") return { coordinate: field.name };
  if (!row.oneValue) return { measure: { quantity: field.name, field: null } };
  const taken = new Set(Object.values(picks).flatMap((pick) => (pick.measure?.quantity === field.name && pick.measure.entry ? [pick.measure.entry] : [])));
  const entry = (field.values as unknown[]).map(String).find((each) => !taken.has(each)) ?? String(field.values[0] ?? "");
  return { measure: { quantity: field.name, field: null, entry } };
}

/** Shown while `opened`; each time it opens (mounted afresh by its owner), from `initial`. */
export function ChartPicker({ opened, title, done, fields, quantities, initial, onClose, onDone }: {
  opened: boolean; title: string; done: string; fields: ChartField[]; quantities: AnalysisQuantity[]; initial: ChartPicks;
  onClose: () => void; onDone: (picks: ChartPicks) => void;
}) {
  const [picks, setPicks] = useState<ChartPicks>(initial);
  const [search, setSearch] = useState("");
  const check = useDomainPost("/api/v1/presentation/chart-check", opened ? { fields: { fields }, placed: picks } : null);
  const checked = check.isPlaceholderData ? undefined : check.data;
  const offers = new Map((check.data?.offers ?? []).map((offer) => [`${offer.field}\u0000${offer.one_value}\u0000${offer.slot}`, offer]));
  const offerOf = (row: Row, slot: ChartSlotName) => offers.get(`${row.field.name}\u0000${row.oneValue}\u0000${slot}`);
  const put = (row: Row, slot: ChartSlotName) => setPicks((now) => placedIn(now, slot, pickOf(row, now)));
  const firstFitting = (row: Row) => SLOT_NAMES.find((slot) => !picks[slot] && offerOf(row, slot)?.fits !== false)
    ?? SLOT_NAMES.find((slot) => offerOf(row, slot)?.fits !== false);
  const shown = fields.flatMap(rowsOf).filter((row) => row.name.toLowerCase().includes(search.trim().toLowerCase()));
  const dropped = (slot: ChartSlotName) => (event: DragEvent) => {
    event.preventDefault();
    const raw = event.dataTransfer.getData(DRAGGED);
    const row = raw && fields.flatMap(rowsOf).find((each) => `${each.field.kind}:${each.field.name}:${each.oneValue}` === raw);
    if (row && offerOf(row, slot)?.fits !== false) put(row, slot);
  };
  const empty = Object.keys(picks).length === 0;
  const suggested = fields.filter((field) => field.kind === "measure").slice(0, 3);
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="xl">
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="lg">
          <Stack gap="xs">
            <TextInput size="xs" aria-label="Find what to chart" placeholder="Find what to chart" leftSection={<IconSearch size={14} />}
              value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
            <ScrollArea.Autosize mah={420} type="auto">
              <Stack gap="sm" pr="xs">
                {GROUPS.map((group) => {
                  const rows = shown.filter((row) => group.of(row.field));
                  if (rows.length === 0) return null;
                  return (
                    <Stack key={group.label} gap={2} role="group" aria-label={group.label}>
                      <Text size="xs" fw={700} c="dimmed" tt="uppercase">{group.label}</Text>
                      {rows.map((row) => (
                        <FieldRow key={row.name} row={row} picks={picks} offerOf={offerOf} onPut={(slot) => put(row, slot)}
                          onFirst={() => { const slot = firstFitting(row); if (slot) put(row, slot); }} />
                      ))}
                    </Stack>
                  );
                })}
                {shown.length === 0 && <Text size="sm" c="dimmed">Nothing offered is called that.</Text>}
              </Stack>
            </ScrollArea.Autosize>
          </Stack>
          <Stack gap="xs">
            {SLOT_NAMES.map((slot) => (
              <Box key={slot}>
                <Slot slot={slot} pick={picks[slot]} fields={fields} quantities={quantities} onDrop={dropped(slot)}
                  onPick={(next) => setPicks((now) => placedIn(now, slot, next))} onClear={() => setPicks((now) => removedFrom(now, slot))} />
                {slot === "x" && (
                  <Group justify="center" my={-4}>
                    <Tooltip label="Swap across and up">
                      <ActionIcon size="sm" variant="subtle" aria-label="Swap across and up" disabled={!picks.x && !picks.y}
                        onClick={() => setPicks((now) => swapped(now, "x", "y"))}><IconArrowsUpDown size={14} /></ActionIcon>
                    </Tooltip>
                  </Group>
                )}
              </Box>
            ))}
          </Stack>
        </SimpleGrid>
        {empty && suggested.length > 0 && (
          <Group gap={6}>
            <Text size="xs" c="dimmed">Start from</Text>
            {suggested.map((field) => (
              <Button key={field.name} size="compact-xs" variant="light"
                onClick={() => setPicks(throughTraining({ name: field.name, axes: field.axes }))}>{field.name} through training</Button>
            ))}
          </Group>
        )}
        <Text size="sm" c={checked?.complete ? undefined : "dimmed"} aria-label="The chart chosen" role="status">
          {check.error ? `What is picked could not be checked: ${check.error.message}`
            : !checked ? " " : checked.complete ? `Chart: ${chartTitle(picks, checked)}, drawn as ${FORM_TEXT[checked.form!] ?? checked.form}`
              : `To make a chart: ${checked.reason}`}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button disabled={!checked?.complete} onClick={() => onDone(picks)}>{done}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** A field offered: dragged to a slot, put in one by its slot's button (one it cannot go in says why), or in the
 * first slot it fits by its name. */
function FieldRow({ row, picks, offerOf, onPut, onFirst }: {
  row: Row; picks: ChartPicks; offerOf: (row: Row, slot: ChartSlotName) => { fits: boolean; reason: string | null } | undefined;
  onPut: (slot: ChartSlotName) => void; onFirst: () => void;
}) {
  const here = (slot: ChartSlotName) => {
    const pick = picks[slot];
    if (!pick) return false;
    if (row.field.kind === "coordinate") return pick.coordinate === row.field.name;
    return pick.measure?.quantity === row.field.name && (pick.measure.entry != null || pick.measure.change != null) === row.oneValue;
  };
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs" px={6} py={2} draggable style={{ borderRadius: 4, cursor: "grab" }}
      onDragStart={(event) => event.dataTransfer.setData(DRAGGED, `${row.field.kind}:${row.field.name}:${row.oneValue}`)}>
      <UnstyledButton onClick={onFirst} style={{ minWidth: 0 }} aria-label={`Pick ${row.name}`}>
        <Text size="sm" truncate>{row.name}</Text>
        <Text size="xs" c="dimmed" truncate>{row.hint}</Text>
      </UnstyledButton>
      <Group gap={2} wrap="nowrap">
        {SLOT_NAMES.map((slot) => {
          const offer = offerOf(row, slot);
          const fits = offer?.fits !== false;
          return (
            <Tooltip key={slot} label={fits ? `Put it in ${SLOT_LABELS[slot]}` : `Not in ${SLOT_LABELS[slot]}: ${offer?.reason}`} withinPortal>
              <ActionIcon size="sm" variant={here(slot) ? "filled" : "light"} color={fits ? undefined : "gray"} aria-label={`Put ${row.name} in ${SLOT_LABELS[slot]}`}
                aria-disabled={!fits} data-disabled={!fits || undefined} aria-pressed={here(slot)} onClick={() => { if (fits) onPut(slot); }}>
                <Text size="xs" fw={700}>{SHORT[slot]}</Text>
              </ActionIcon>
            </Tooltip>
          );
        })}
      </Group>
    </Group>
  );
}

/** A slot: what it holds (cleared by its ×), a field dropped on it; a measure there chosen further. */
function Slot({ slot, pick, fields, quantities, onDrop, onPick, onClear }: {
  slot: ChartSlotName; pick: ChartPick | undefined; fields: ChartField[]; quantities: AnalysisQuantity[];
  onDrop: (event: DragEvent) => void; onPick: (next: ChartPick) => void; onClear: () => void;
}) {
  const label = SLOT_LABELS[slot];
  const measure = pick?.measure;
  const field = measure && fields.find((each) => each.kind === "measure" && each.name === measure.quantity);
  const quantity = measure && quantities.find((each) => each.name === measure.quantity);
  const axes = field?.axes.join(" × ") || "entry";
  const changed = (next: Partial<NonNullable<ChartPick["measure"]>>) => measure && onPick({ measure: { ...measure, ...next } });
  return (
    <Box role="group" aria-label={label} p="xs" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}
      style={{ border: `1px ${pick ? "solid" : "dashed"} var(--mantine-color-default-border)`, borderRadius: 6, minHeight: 56 }}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="xs" fw={700}>{label}</Text>
        {pick && <CloseButton size="sm" aria-label={`Clear ${label}`} onClick={onClear} />}
      </Group>
      {!pick ? <Text size="xs" c="dimmed">Drag a row here, or press its {SHORT[slot]}</Text>
        : pick.coordinate ? <Text size="sm">{pick.coordinate}</Text> : measure && (
          <Stack gap={4}>
            <Text size="sm">{measure.quantity}</Text>
            <Group gap={4}>
              {field && field.fields.length > 1 && (
                <Select size="xs" w={150} aria-label={`${label}: value of each analysis`} allowDeselect={false} value={measure.field ?? field.fields[0]!}
                  data={field.fields.map((each) => ({ value: each, label: quantity ? fieldText(each, quantity) : each }))}
                  onChange={(next) => next !== null && changed({ field: next })} />
              )}
              {field?.of === "entries" && (
                <Select size="xs" w={150} aria-label={`${label}: entries`} allowDeselect={false} value={measure.entry ?? ""}
                  data={[{ value: "", label: `every ${axes}` }, ...(field.values as unknown[]).map((each) => ({ value: String(each), label: String(each) }))]}
                  onChange={(next) => next !== null && changed({ entry: next === "" ? null : next })} />
              )}
              <Select size="xs" w={210} aria-label={`${label}: measured as`} allowDeselect={false} value={measure.change ?? ""}
                data={[{ value: "", label: "its value" }, { value: "previous", label: "its change from the checkpoint before" },
                  { value: "final", label: "its change from the last checkpoint" }]}
                onChange={(next) => next !== null && changed({ change: next === "" ? null : next })} />
              {measure.change && (
                <SegmentedControl size="xs" aria-label={`${label}: distance`} value={measure.distance ?? "l2"}
                  onChange={(next) => changed({ distance: next })}
                  data={[{ value: "l2", label: "how far (L2)" }, { value: "relative", label: "relative to its size" }]} />
              )}
            </Group>
          </Stack>
        )}
    </Box>
  );
}
