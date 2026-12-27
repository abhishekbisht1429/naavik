/** Editing a chart's encoding: every field the analyses offer (`/presentation/analysis/chart-fields`), filtered by
 * name and grouped, put in a channel (x, y, z, color) by its channel's button or dragged there; the core says
 * after each change what the encoding makes and, for every field and channel, whether it can still make a chart
 * or why not (`/presentation/chart-check`), so a field that cannot go somewhere says why. A measure in a channel
 * is set further there: its reduction over samples, every entry or one, itself or its Δ. */

import { ActionIcon, Box, Button, CloseButton, Group, Modal, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Text, TextInput, Tooltip,
  UnstyledButton } from "@mantine/core";
import { IconArrowsUpDown, IconSearch } from "@tabler/icons-react";
import { type DragEvent, useState } from "react";

import type { AnalysisQuantity, ChartPick } from "../../api/analysis";
import { useDomainPost } from "../../api/hooks";
import type { ChartField } from "../../api/presentation";
import type { ChartSlotName } from "../../ui/figures";
import { ALONG_TRAINING, chartTitle, type ChartEncoding, type ChartSpace, coordinateText, measureText, placedIn, removedFrom, SLOT_LABELS, SLOT_NAMES, swapped,
  throughTraining } from "./chartEncoding";
import { CombineControl } from "./CombineControl";

/** What each form the core names is, in words. */
export const FORM_TEXT: Record<string, string> = {
  spread: "distribution", against: "scatter", lines: "line", categories: "categorical line", path: "3-D trajectory", grid: "heatmap",
  surface: "surface",
};

/** The groups fields are listed in, by what they are. */
const groupsOf = (space: ChartSpace): { label: string; of: (field: ChartField) => boolean }[] => [
  { label: space.group, of: (field) => field.kind === "coordinate" && field.of === "place" },
  { label: "Hyperparameters", of: (field) => field.kind === "coordinate" && field.of === "setting" },
  { label: "Metric dimensions", of: (field) => field.kind === "coordinate" && field.of === "entries" },
  { label: "Metrics", of: (field) => field.kind === "measure" },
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

function rowsOf(field: ChartField, names: ReadonlyMap<string, string>, space: ChartSpace): Row[] {
  const axes = field.axes.join(", ") || "entry";
  if (field.kind === "coordinate") {
    const name = coordinateText(field.name, names);
    const values = `${field.values.length} values${field.ordered ? "" : ", categorical"}`;
    const hint = field.of === "place" ? space.placeHint : name === field.name ? values : `${field.name} · ${values}`;
    return [{ field, oneValue: false, name, hint }];
  }
  if (field.of !== "entries") return [{ field, oneValue: false, name: field.name, hint: `a scalar per ${space.per}` }];
  return [
    { field, oneValue: false, name: `${field.name}[${axes}]`, hint: `a value per ${axes}, the ${axes} a coordinate too` },
    { field, oneValue: true, name: `${field.name}[${axes}=…]`, hint: `a scalar per ${space.per}: one ${axes}${space.changes ? ", or the Δ of all" : ""}` },
  ];
}

/** The `ChartPick` a row stands for: a measure one at a time is an entry not placed yet (as the core offers it). */
function pickOf(row: Row, encoding: ChartEncoding): ChartPick {
  const { field } = row;
  if (field.kind === "coordinate") return { coordinate: field.name };
  if (!row.oneValue) return { measure: { quantity: field.name, field: null } };
  const taken = new Set(Object.values(encoding).flatMap((pick) => (pick.measure?.quantity === field.name && pick.measure.entry ? [pick.measure.entry] : [])));
  const entry = (field.values as unknown[]).map(String).find((each) => !taken.has(each)) ?? String(field.values[0] ?? "");
  return { measure: { quantity: field.name, field: null, entry } };
}

/** Shown while `opened`; each time it opens (mounted afresh by its owner), from `initial`. */
export function ChartEditor({ opened, title, done, fields, quantities, names, initial, onClose, onDone, space = ALONG_TRAINING }: {
  opened: boolean; title: string; done: string; fields: ChartField[]; quantities: AnalysisQuantity[];
  /** What coordinates are called on the page (`coordinateNames`). */
  names: ReadonlyMap<string, string>;
  initial: ChartEncoding; onClose: () => void; onDone: (encoding: ChartEncoding) => void;
  /** What the charts are placed along (left out: training). */
  space?: ChartSpace;
}) {
  const [encoding, setEncoding] = useState<ChartEncoding>(initial);
  const [search, setSearch] = useState("");
  const check = useDomainPost("/api/v1/presentation/chart-check", opened ? { fields: { fields }, placed: encoding } : null);
  const checked = check.isPlaceholderData ? undefined : check.data;
  const offers = new Map((check.data?.offers ?? []).map((offer) => [`${offer.field}\u0000${offer.one_value}\u0000${offer.slot}`, offer]));
  const offerOf = (row: Row, slot: ChartSlotName) => offers.get(`${row.field.name}\u0000${row.oneValue}\u0000${slot}`);
  const put = (row: Row, slot: ChartSlotName) => setEncoding((now) => placedIn(now, slot, pickOf(row, now)));
  const firstFitting = (row: Row) => SLOT_NAMES.find((slot) => !encoding[slot] && offerOf(row, slot)?.fits !== false)
    ?? SLOT_NAMES.find((slot) => offerOf(row, slot)?.fits !== false);
  const shown = fields.flatMap((field) => rowsOf(field, names, space)).filter((row) => row.name.toLowerCase().includes(search.trim().toLowerCase()));
  const dropped = (slot: ChartSlotName) => (event: DragEvent) => {
    event.preventDefault();
    const raw = event.dataTransfer.getData(DRAGGED);
    const row = raw && fields.flatMap((field) => rowsOf(field, names, space)).find((each) => `${each.field.kind}:${each.field.name}:${each.oneValue}` === raw);
    if (row && offerOf(row, slot)?.fits !== false) put(row, slot);
  };
  const empty = Object.keys(encoding).length === 0;
  const suggested = fields.filter((field) => field.kind === "measure").slice(0, 3);
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="xl">
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="lg">
          <Stack gap="xs">
            <TextInput size="xs" aria-label="Filter fields" placeholder="Filter fields" leftSection={<IconSearch size={14} />}
              value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
            <ScrollArea.Autosize mah={420} type="auto">
              <Stack gap="sm" pr="xs">
                {groupsOf(space).map((group) => {
                  const rows = shown.filter((row) => group.of(row.field));
                  if (rows.length === 0) return null;
                  return (
                    <Stack key={group.label} gap={2} role="group" aria-label={group.label}>
                      <Text size="xs" fw={700} c="dimmed" tt="uppercase">{group.label}</Text>
                      {rows.map((row) => (
                        <FieldRow key={row.name} row={row} encoding={encoding} offerOf={offerOf} onPut={(slot) => put(row, slot)}
                          onFirst={() => { const slot = firstFitting(row); if (slot) put(row, slot); }} />
                      ))}
                    </Stack>
                  );
                })}
                {shown.length === 0 && <Text size="sm" c="dimmed">No field matches.</Text>}
              </Stack>
            </ScrollArea.Autosize>
          </Stack>
          <Stack gap="xs">
            {SLOT_NAMES.map((slot) => (
              <Box key={slot}>
                <Slot slot={slot} pick={encoding[slot]} fields={fields} quantities={quantities} names={names} changes={space.changes} onDrop={dropped(slot)}
                  onPick={(next) => setEncoding((now) => placedIn(now, slot, next))} onClear={() => setEncoding((now) => removedFrom(now, slot))} />
                {slot === "x" && (
                  <Group justify="center" my={-4}>
                    <Tooltip label="Swap x and y">
                      <ActionIcon size="sm" variant="subtle" aria-label="Swap x and y" disabled={!encoding.x && !encoding.y}
                        onClick={() => setEncoding((now) => swapped(now, "x", "y"))}><IconArrowsUpDown size={14} /></ActionIcon>
                    </Tooltip>
                  </Group>
                )}
              </Box>
            ))}
          </Stack>
        </SimpleGrid>
        {empty && suggested.length > 0 && (
          <Group gap={6}>
            <Text size="xs" c="dimmed">Suggestions</Text>
            {suggested.map((field) => (
              <Button key={field.name} size="compact-xs" variant="light"
                onClick={() => setEncoding(throughTraining({ name: field.name, axes: field.axes }, null, space.place))}>{field.name} vs {coordinateText(space.place, names)}</Button>
            ))}
          </Group>
        )}
        <Text size="sm" c={checked?.complete ? undefined : "dimmed"} aria-label="The chart chosen" role="status">
          {check.error ? `The encoding could not be checked: ${check.error.message}`
            : !checked ? " " : checked.complete ? `${chartTitle(encoding, names)} — ${FORM_TEXT[checked.form!] ?? checked.form}`
              : `To make a chart: ${checked.reason}`}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button disabled={!checked?.complete} onClick={() => onDone(encoding)}>{done}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** A field offered: dragged to a slot, put in one by its slot's button (one it cannot go in says why), or in the
 * first slot it fits by its name. */
function FieldRow({ row, encoding, offerOf, onPut, onFirst }: {
  row: Row; encoding: ChartEncoding; offerOf: (row: Row, slot: ChartSlotName) => { fits: boolean; reason: string | null } | undefined;
  onPut: (slot: ChartSlotName) => void; onFirst: () => void;
}) {
  const here = (slot: ChartSlotName) => {
    const pick = encoding[slot];
    if (!pick) return false;
    if (row.field.kind === "coordinate") return pick.coordinate === row.field.name;
    return pick.measure?.quantity === row.field.name && (pick.measure.entry != null || pick.measure.change != null) === row.oneValue;
  };
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs" px={6} py={2} draggable style={{ borderRadius: 4, cursor: "grab" }}
      onDragStart={(event) => event.dataTransfer.setData(DRAGGED, `${row.field.kind}:${row.field.name}:${row.oneValue}`)}>
      <UnstyledButton onClick={onFirst} style={{ minWidth: 0 }} aria-label={`Add ${row.name}`}>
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

/** A channel: what it holds (cleared by its ×), a field dropped on it; a measure there set further. */
function Slot({ slot, pick, fields, quantities, names, changes, onDrop, onPick, onClear }: {
  slot: ChartSlotName; pick: ChartPick | undefined; fields: ChartField[]; quantities: AnalysisQuantity[]; names: ReadonlyMap<string, string>; changes: boolean;
  onDrop: (event: DragEvent) => void; onPick: (next: ChartPick) => void; onClear: () => void;
}) {
  const label = SLOT_LABELS[slot];
  const measure = pick?.measure;
  const field = measure && fields.find((each) => each.kind === "measure" && each.name === measure.quantity);
  const quantity = measure && quantities.find((each) => each.name === measure.quantity);
  const axes = field?.axes.join(", ") || "entry";
  const changed = (next: Partial<NonNullable<ChartPick["measure"]>>) => measure && onPick({ measure: { ...measure, ...next } });
  return (
    <Box role="group" aria-label={label} p="xs" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}
      style={{ border: `1px ${pick ? "solid" : "dashed"} var(--mantine-color-default-border)`, borderRadius: 6, minHeight: 56 }}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="xs" fw={700}>{label}</Text>
        {pick && <CloseButton size="sm" aria-label={`Clear ${label}`} onClick={onClear} />}
      </Group>
      {!pick ? <Text size="xs" c="dimmed">Drop a field here</Text>
        : pick.coordinate ? <Text size="sm" title={pick.coordinate}>{coordinateText(pick.coordinate, names)}</Text> : measure && (
          <Stack gap={4}>
            <Text size="sm" ff="monospace">{measureText(measure)}</Text>
            <Group gap={4}>
              {quantity && <CombineControl quantity={quantity} labelled={false}
                weights={quantities.filter((each) => each.kind === "scalar").map((each) => each.name)} />}
              {field?.of === "entries" && (
                <Select size="xs" w={150} aria-label={`${label}: entries`} allowDeselect={false} value={measure.entry ?? ""}
                  data={[{ value: "", label: `all ${axes}` }, ...(field.values as unknown[]).map((each) => ({ value: String(each), label: String(each) }))]}
                  onChange={(next) => next !== null && changed({ entry: next === "" ? null : next })} />
              )}
              {changes && <Select size="xs" w={210} aria-label={`${label}: transform`} allowDeselect={false} value={measure.change ?? ""}
                data={[{ value: "", label: "none" }, { value: "previous", label: "Δ vs previous checkpoint" },
                  { value: "final", label: "Δ vs final checkpoint" }]}
                onChange={(next) => next !== null && changed({ change: next === "" ? null : next })} />}
              {measure.change && (
                <SegmentedControl size="xs" aria-label={`${label}: distance`} value={measure.distance ?? "l2"}
                  onChange={(next) => changed({ distance: next })}
                  data={[{ value: "l2", label: "‖Δ‖₂ (L2)" }, { value: "relative", label: "‖Δ‖₂ / ‖x‖₂ (relative L2)" }]} />
              )}
            </Group>
          </Stack>
        )}
    </Box>
  );
}
