/** The results page's charts: a list of charts below the tree of runs, each
 * one quantity's view (through training as lines, a grid or its numbers; per
 * entry of an axis for each run; every run at one point; how far it moved;
 * over two settings), of the runs picked on the tree or of runs it keeps as
 * its own (a grid over two settings: every run analysed). Charts are added, removed,
 * moved, duplicated and made full width; one to three side by side; every
 * line chart along training zooms with the others. A chart asks for its data
 * only once it has come into view. Kept per page tab, like the tree. */

import { ActionIcon, Box, Button, Group, Menu, Modal, SegmentedControl, Select, Stack, Text, Title } from "@mantine/core";
import { IconChevronDown, IconChevronUp, IconDots, IconPlus, IconX } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { AnalysisQuantity, AnalysisSetting } from "../../api/analysis";
import { opensAsGrid } from "../../ui/figures";
import { useKept } from "../../ui/kept";
import { plural } from "../missions/describe";
import {
  Against, type AgainstAxes, type Asking, AtOnePoint, EachRun, fieldText, HowFarItMoved, type LaidOut, OverSettings, singleValues, ThroughTraining,
  type ThroughView,
} from "./ResultsSections";
import { type AnalysedTree, checkpointsOf, picksOf, shownOf } from "./analysedTree";
import { layableSettings, shownBy } from "./resultsTable";

/** What a chart shows of its quantity. */
export type ChartKind = "through" | "each-run" | "at-point" | "moved" | "over-settings" | "against";

export interface ChartSpec {
  /** Unique among the page's charts. */
  id: string;
  quantity: string;
  /** One entry of a quantity with an axis, as a single value ("through" only); null: the quantity. */
  entry: string | null;
  kind: ChartKind;
  /** "through": how it is drawn (null: by how many runs are shown). */
  view: ThroughView | null;
  /** The value of each analysis (null: the quantity's first). */
  field: string | null;
  /** The checkpoints it keeps as its own, by pick key (null: those picked on the tree). */
  kept: string[] | null;
  /** Across the whole row. */
  wide: boolean;
  /** "over-settings": the settings down and across, and those held (null: the first two the analyses differ in). */
  laidOut?: LaidOut | null;
  /** "against": its values across, up and third, and what colours its points (its quantity: the one across). */
  against?: AgainstAxes | null;
}

/** What every chart is asked with: the page's choices, without a quantity of its own; the tree of runs and
 * the checkpoints picked on it (a chart's own picks, when it keeps some, are of that tree too). */
export type ChartsAsking = Omit<Asking, "quantity" | "entry" | "field" | "shown" | "isShown" | "checkpoints"> & {
  tree: AnalysedTree;
  picked: ReadonlySet<string>;
};

let made = 0;
const newId = () => `chart-${Date.now().toString(36)}-${(made += 1)}`;

/** The overview: the first chart, never removed, of one quantity (picked in its title) through training (with
 * an axis: each run's entries); open, or folded away. */
interface Overview {
  quantity: string;
  field: string | null;
  view: ThroughView | null;
  open: boolean;
}

/** The overview a page opens with: its first quantity that is not only a weight of others. */
function firstOverview(quantities: AnalysisQuantity[]): Overview {
  const quantity = quantities.find((each) => each.weighs.length === 0) ?? quantities[0];
  return { quantity: quantity?.name ?? "", field: null, view: null, open: true };
}

/** The overview as a chart. */
function overviewChart(overview: Overview, quantities: AnalysisQuantity[]): ChartSpec {
  const axis = quantities.find((each) => each.name === overview.quantity)?.axis ?? null;
  return { id: "overview", quantity: overview.quantity, entry: null, kind: axis ? "each-run" : "through", view: overview.view,
    field: overview.field, kept: null, wide: true };
}

/** What a chart is called: its quantity (and entry) and what it shows of it. */
export function chartTitle(spec: ChartSpec, quantity: AnalysisQuantity | undefined): string {
  if (spec.kind === "against" && spec.against) {
    const { x, y, z } = spec.against;
    return `${y} against ${x}${z ? ` and ${z}` : ""}`;
  }
  const per = quantity?.axis ?? "entry";
  const what = {
    "through": "through training", "each-run": `per ${per}, each run`, "at-point": `per ${per}, every run at one point`,
    "moved": "how far it moved", "over-settings": "over two settings", "against": "against another",
  }[spec.kind];
  return `${spec.quantity}${spec.entry !== null ? ` · ${spec.entry}` : ""} · ${what}`;
}

/** Whether `element` has come into view (at least once); where that cannot be told, it has. */
function useSeen(element: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !element.current) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: "200px" });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [seen, element]);
  return seen;
}

export function ResultsCharts({ asking, keptAs }: { asking: ChartsAsking; keptAs: string }) {
  const [overview, setOverview] = useKept<Overview>(`results-overview:${keptAs}`, () => firstOverview(asking.quantities));
  const [charts, setCharts] = useKept<ChartSpec[]>(`results-charts:${keptAs}`, () => []);
  const [side, setSide] = useKept<string>(`results-side:${keptAs}`, "2");
  const [adding, setAdding] = useState(false);
  const change = (id: string, next: Partial<ChartSpec>) => setCharts((now) => now.map((each) => (each.id === id ? { ...each, ...next } : each)));
  const move = (index: number, by: number) => setCharts((now) => {
    const next = [...now];
    const [taken] = next.splice(index, 1);
    next.splice(Math.max(0, Math.min(next.length, index + by)), 0, taken!);
    return next;
  });
  return (
    <Stack gap="sm" aria-label="Charts" role="region">
      <Chart spec={overviewChart(overview, asking.quantities)} asking={asking}
        onChange={({ quantity, field, view }) => setOverview((now) => ({
          ...now, ...(quantity !== undefined && { quantity }), ...(field !== undefined && { field }), ...(view !== undefined && { view }),
        }))}
        overview={{ open: overview.open, onOpen: (open) => setOverview((now) => ({ ...now, open })) }} />
      <Group justify="space-between">
        <Title order={4}>Charts</Title>
        <Group gap="sm">
          <Group gap={6}>
            <Text size="xs">Side by side</Text>
            <SegmentedControl size="xs" aria-label="Charts side by side" value={side} onChange={setSide} data={["1", "2", "3"]} />
          </Group>
          <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>Add chart</Button>
        </Group>
      </Group>
      {charts.length === 0 && <Text size="sm" c="dimmed">No other chart: add one to see more of what the analyses measured.</Text>}
      {/* Each chart zooms alone: charts of different quantities and places share no range. */}
      <Box style={{ display: "grid", gridTemplateColumns: `repeat(${side}, minmax(0, 1fr))`, gap: "var(--mantine-spacing-md)" }}>
        {charts.map((spec, index) => (
          <Chart key={spec.id} spec={spec} asking={asking} onChange={(next) => change(spec.id, next)} inList={{
            side: Number(side), first: index === 0, last: index === charts.length - 1,
            onRemove: () => setCharts((now) => now.filter((each) => each.id !== spec.id)), onMove: (by) => move(index, by),
            onDuplicate: () => setCharts((now) => [...now.slice(0, index + 1), { ...spec, id: newId() }, ...now.slice(index + 1)]),
          }} />
        ))}
      </Box>
      <AddChart opened={adding} quantities={asking.quantities} settings={asking.settings} onClose={() => setAdding(false)}
        onAdd={(spec) => { setCharts((now) => [...now, spec]); setAdding(false); }} />
    </Stack>
  );
}

/** A chart of the list's: where it stands in it, how many side by side, and how it is moved, duplicated and removed. */
interface InList {
  side: number;
  first: boolean;
  last: boolean;
  onRemove: () => void;
  onMove: (by: number) => void;
  onDuplicate: () => void;
}

/** One chart: of the list (`inList`), or the overview (`overview`: its quantity picked in its title, folded away). */
function Chart({ spec, asking, onChange, inList, overview }: {
  spec: ChartSpec; asking: ChartsAsking; onChange: (next: Partial<ChartSpec>) => void;
  inList?: InList; overview?: { open: boolean; onOpen: (open: boolean) => void };
}) {
  const box = useRef<HTMLDivElement>(null);
  const seen = useSeen(box);
  const quantity = asking.quantities.find((each) => each.name === spec.quantity);
  const picks = useMemo(() => (spec.kept ? picksOf(spec.kept, asking.tree) : asking.picked), [spec.kept, asking.tree, asking.picked]);
  const shown = useMemo(() => shownOf(picks, asking.tree), [picks, asking.tree]);
  const checkpoints = useMemo(() => checkpointsOf(picks, asking.tree), [picks, asking.tree]);
  const isShown = useMemo(() => shownBy(asking.analyses, shown), [asking.analyses, shown]);
  const title = chartTitle(spec, quantity);
  const field = quantity && spec.field !== null && quantity.fields.includes(spec.field) ? spec.field : quantity?.fields[0];
  const count = asking.analyses.filter((each) => shown.has(each.key)).length;
  const view: ThroughView = spec.view ?? (opensAsGrid(count) ? "grid" : "lines");
  const chartAsking: Asking | null = quantity && field && checkpoints.length > 0
    ? { ...asking, quantity, entry: spec.entry, field, shown, isShown, checkpoints } : null;
  const layable = useMemo(() => layableSettings(asking.settings), [asking.settings]);
  const laidOut: LaidOut | null = spec.laidOut ?? (layable.length >= 2 ? { rows: layable[0]!.name, columns: layable[1]!.name, fixed: {} } : null);
  return (
    <Box ref={box} role="region" aria-label={overview ? `Overview: ${title}` : title} p="sm"
      style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8, gridColumn: spec.wide ? "1 / -1" : undefined, minWidth: 0 }}>
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap" align="center">
          {overview ? (
            <Group gap={6} wrap="nowrap">
              <Select size="xs" aria-label="What the overview shows" w={240} searchable allowDeselect={false} value={spec.quantity}
                data={asking.quantities.map((each) => each.name)} styles={{ input: { fontWeight: 600 } }}
                onChange={(value) => value !== null && onChange({ quantity: value, field: null, view: null })} />
              <Text fw={600} size="sm">{title.slice(`${spec.quantity} · `.length)}</Text>
            </Group>
          ) : <Text fw={600} size="sm" style={{ overflowWrap: "anywhere" }}>{title}</Text>}
          {overview && (
            <ActionIcon variant="subtle" size="sm" aria-label={overview.open ? "Fold the overview away" : "Open the overview"}
              aria-expanded={overview.open} onClick={() => overview.onOpen(!overview.open)}>
              {overview.open ? <IconChevronUp size={16} /> : <IconChevronDown size={16} />}
            </ActionIcon>
          )}
          {inList && <Group gap={4} wrap="nowrap">
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <ActionIcon variant="subtle" size="sm" aria-label={`More for ${title}`}><IconDots size={16} /></ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                {spec.kept
                  ? <Menu.Item onClick={() => onChange({ kept: null })}>Follow the picks</Menu.Item>
                  : <Menu.Item onClick={() => onChange({ kept: [...asking.picked].filter((key) => asking.tree.pickable.has(key)) })}>Keep these picks</Menu.Item>}
                <Menu.Item disabled={inList.first} onClick={() => inList.onMove(-1)}>Move up</Menu.Item>
                <Menu.Item disabled={inList.last} onClick={() => inList.onMove(1)}>Move down</Menu.Item>
                {inList.side > 1 && <Menu.Item onClick={() => onChange({ wide: !spec.wide })}>{spec.wide ? "Half width" : "Full width"}</Menu.Item>}
                <Menu.Item onClick={inList.onDuplicate}>Duplicate</Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <ActionIcon variant="subtle" size="sm" aria-label={`Remove ${title}`} onClick={inList.onRemove}><IconX size={16} /></ActionIcon>
          </Group>}
        </Group>
        {(!overview || overview.open) && <>
        {quantity && (
          <Group gap="sm">
            {spec.kind === "through" && (
              <SegmentedControl size="xs" aria-label={`${title}: shown as`} value={view} onChange={(value) => onChange({ view: value as ThroughView })}
                data={[{ value: "lines", label: "Lines" }, { value: "grid", label: "Grid" }, { value: "numbers", label: "Numbers" }]} />
            )}
            {quantity.fields.length > 1 && spec.kind !== "against" && (
              <Select size="xs" aria-label={`${title}: value of each analysis`} w={190} allowDeselect={false} value={field}
                data={quantity.fields.map((each) => ({ value: each, label: fieldText(each, quantity) }))} onChange={(value) => value !== null && onChange({ field: value })} />
            )}
          </Group>
        )}
        {spec.kept && (
          <Group gap={6}>
            <Text size="xs" c="dimmed">keeps its own picks ({plural(checkpoints.length, "checkpoint")} of {plural(count, "run")}), whatever is picked on the tree</Text>
            <Button size="compact-xs" variant="subtle" onClick={() => onChange({ kept: null })}>Follow the picks</Button>
          </Group>
        )}
        {quantity?.weight && <Text size="xs" c="dimmed">each value of {quantity.name} is weighed by {quantity.weight}</Text>}
        {!quantity || !field ? <Text size="sm" c="dimmed">The analyses shown did not measure {spec.quantity}.</Text>
          : !chartAsking ? <Text size="sm" c="dimmed">None of the checkpoints this chart keeps is analysed any more: follow the picks.</Text>
          : spec.kind === "through" ? <ThroughTraining asking={chartAsking} view={view} enabled={seen} />
            : spec.kind === "each-run" ? <EachRun asking={chartAsking} enabled={seen} />
              : spec.kind === "at-point" ? <AtOnePoint asking={chartAsking} enabled={seen} />
                : spec.kind === "moved" ? <HowFarItMoved asking={chartAsking} enabled={seen} />
                  : spec.kind === "against" && spec.against ? <Against asking={chartAsking} enabled={seen} axes={spec.against}
                    onAxes={(next) => onChange({ against: next, quantity: quantityOf(next.x, asking.quantities) })} />
                  : laidOut ? <OverSettings key={asking.base.along} asking={chartAsking} enabled={seen} laidOut={laidOut} onLaidOut={(next) => onChange({ laidOut: next })} />
                    : <Text size="sm" c="dimmed">The analyses shown differ in fewer than two settings.</Text>}
        </>}
      </Stack>
    </Box>
  );
}

/** Choosing a chart: what was measured (a quantity, or one entry of a quantity with an axis), then what to show of it. */
/** What the dialog offers to show: a chart kind, or one entry of a quantity with an axis through training, over
 * two settings or against another value. */
type Offered = ChartKind | "entry" | "entry-over-settings" | "entry-against";

/** The quantity a single value is of: `name`, or the quantity with an axis `name/entry` is an entry of. */
export function quantityOf(value: string, quantities: AnalysisQuantity[]): string {
  if (quantities.some((each) => each.name === value)) return value;
  const cut = value.lastIndexOf("/");
  return cut < 0 ? value : value.slice(0, cut);
}

function AddChart({ opened, quantities, settings, onClose, onAdd }: {
  opened: boolean; quantities: AnalysisQuantity[]; settings: AnalysisSetting[]; onClose: () => void; onAdd: (spec: ChartSpec) => void;
}) {
  const [name, setName] = useState<string | null>(null);
  const [kind, setKind] = useState<Offered>("through");
  const twoSettings = layableSettings(settings).length >= 2;
  const [entry, setEntry] = useState<string | null>(null);
  const [against, setAgainst] = useState<string | null>(null);
  const quantity = quantities.find((each) => each.name === name);
  const per = quantity?.axis ?? "entry";
  const kinds: { value: Offered; label: string }[] = quantity?.axis
    ? [{ value: "each-run", label: `each ${per} through training, for each run` }, { value: "at-point", label: "every run at one point" },
      { value: "entry", label: `one ${per} through training` }, { value: "moved", label: `how far it moved (every ${per} together)` },
      ...(twoSettings ? [{ value: "entry-over-settings" as const, label: `one ${per} over two settings` }] : []),
      { value: "entry-against", label: `one ${per} against another value` }]
    : [{ value: "through", label: "through training" }, { value: "moved", label: "how far it moved" },
      ...(twoSettings ? [{ value: "over-settings" as const, label: "over two settings" }] : []),
      { value: "against", label: "against another value" }];
  const chosenKind = kinds.some((each) => each.value === kind) ? kind : kinds[0]!.value;
  const asEntry = chosenKind === "entry" || chosenKind === "entry-over-settings" || chosenKind === "entry-against";
  const asAgainst = chosenKind === "against" || chosenKind === "entry-against";
  const across = quantity && (asEntry ? (entry !== null ? `${quantity.name}/${entry}` : null) : quantity.name);
  const ready = quantity !== undefined && (!asEntry || entry !== null) && (!asAgainst || (against !== null && against !== across));
  return (
    <Modal opened={opened} onClose={onClose} title="Add a chart" size="lg">
      <Stack gap="sm">
        <Select label="What it measured" aria-label="What it measured" placeholder="pick one" searchable value={name} onChange={setName}
          data={quantities.map((each) => ({ value: each.name, label: each.axis ? `${each.name} · per ${each.axis} (${each.entries.length})` : each.name }))} />
        {quantity && (
          <Stack gap={4}>
            <Text size="sm" fw={500}>Show it as</Text>
            <SegmentedControl orientation="vertical" aria-label="Show it as" value={chosenKind} onChange={(value) => setKind(value as Offered)} data={kinds} />
          </Stack>
        )}
        {quantity?.axis && asEntry && (
          <Select label={`Which ${per}`} aria-label={`Which ${per}`} placeholder="pick one" searchable value={entry} onChange={setEntry} data={quantity.entries} />
        )}
        {asAgainst && (
          <Select label="Against" aria-label="Against" placeholder="pick one" searchable value={against} onChange={setAgainst}
            data={singleValues(quantities).filter((each) => each !== across)} />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready} onClick={() => {
            if (!quantity) return;
            const made: ChartKind = chosenKind === "entry" ? "through" : chosenKind === "entry-over-settings" ? "over-settings"
              : chosenKind === "entry-against" ? "against" : chosenKind;
            onAdd({ id: newId(), quantity: quantity.name, entry: asEntry ? entry : null, kind: made, view: null, field: null, kept: null, wide: false,
              against: asAgainst ? { x: across!, y: against!, z: null, colourBy: null } : null });
            setName(null); setEntry(null); setAgainst(null); setKind("through");
          }}>Add</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
