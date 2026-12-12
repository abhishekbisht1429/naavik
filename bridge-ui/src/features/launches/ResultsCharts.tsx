/** The results page's charts: the overview, then a list of charts below the tree of runs, each one
 * quantity's view (through training as lines, a grid or its numbers; per entry of an axis for each run;
 * every run at one point; how far it moved; over one or two settings; against others; its spread), of the
 * checkpoints picked on the tree or of picks it keeps as its own. Charts are added by their axes, removed,
 * moved and duplicated; laid out in a grid (`chartGrid`), each resized by its corner or sized by the
 * layout. Each zooms alone. A chart asks for its data only once it has come into view. Kept per page tab,
 * like the tree. */

import { ActionIcon, Box, Button, Group, Menu, Modal, SegmentedControl, Select, Stack, Text, Title } from "@mantine/core";
import { IconChevronDown, IconChevronUp, IconDots, IconPlus, IconX } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { AnalysisQuantity, AnalysisSetting } from "../../api/analysis";
import { drawnHeightIn, FigureHeight, opensAsGrid } from "../../ui/figures";
import { ResizeHandle } from "../../ui/ResizeHandle";
import { useKept } from "../../ui/kept";
import { plural } from "../missions/describe";
import {
  Against, type AgainstAxes, type Asking, AtOnePoint, EachRun, fieldText, HowFarItMoved, type LaidOut, OverSettings, Spread, type SpreadView, ThroughTraining,
  type ThroughView,
} from "./ResultsSections";
import { type AxisChoice, chartOf, needsY, needsZ, valueOf, xChoices, yChoices, zChoices } from "./chartAxes";
import { type AnalysedTree, checkpointsOf, picksOf, shownOf } from "./analysedTree";
import { type ChartSize, type ChartsLayout, GRID_COLUMNS, heightNear, heightStep, LAYOUTS, type OwnSize, sizeOf, spanNear, spanStep } from "./chartGrid";
import { layableSettings, shownBy } from "./resultsTable";

/** What a chart shows of its quantity. */
export type ChartKind = "through" | "each-run" | "at-point" | "moved" | "over-settings" | "against" | "spread";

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
  /** How many of the grid's columns it spans (null: as its layout says). */
  span: number | null;
  /** How tall its figures are, in pixels (null: as its layout says). */
  height: number | null;
  /** "over-settings": the settings down and across, and those held (null: the first two the analyses differ in). */
  laidOut?: LaidOut | null;
  /** "against": its values across, up and third, and what colours its points (its quantity: the one across). */
  against?: AgainstAxes | null;
  /** "spread": a strip of dots or a histogram (null: a strip). */
  spreadView?: SpreadView | null;
  /** Its lines' colours: by this setting (null or one no longer offered: the first offered). */
  colourBy?: string | null;
}

/** What every chart is asked with: the page's choices, without a quantity of its own; the tree of runs and
 * the checkpoints picked on it (a chart's own picks, when it keeps some, are of that tree too). */
export type ChartsAsking = Omit<Asking, "quantity" | "entry" | "field" | "shown" | "isShown" | "checkpoints" | "colourBy"> & {
  tree: AnalysedTree;
  picked: ReadonlySet<string>;
  /** What a chart's lines can be coloured by (each a setting), and what they are at first. */
  colouring: { options: { value: string; label: string }[]; first: string | null };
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
  /** How tall its figures are (null: as drawn). */
  height: number | null;
  colourBy: string | null;
}

/** The overview a page opens with: its first quantity that is not only a weight of others. */
function firstOverview(quantities: AnalysisQuantity[]): Overview {
  const quantity = quantities.find((each) => each.weighs.length === 0) ?? quantities[0];
  return { quantity: quantity?.name ?? "", field: null, view: null, open: true, height: null, colourBy: null };
}

/** The overview as a chart. */
function overviewChart(overview: Overview, quantities: AnalysisQuantity[]): ChartSpec {
  const axis = quantities.find((each) => each.name === overview.quantity)?.axis ?? null;
  return { id: "overview", quantity: overview.quantity, entry: null, kind: axis ? "each-run" : "through", view: overview.view,
    field: overview.field, kept: null, span: GRID_COLUMNS, height: overview.height, colourBy: overview.colourBy };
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
    "moved": "how far it moved", "over-settings": spec.laidOut?.columns === null ? "over one setting" : "over two settings",
    "against": "against another", "spread": "spread over the analyses",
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
  const [layout, setLayout] = useKept<ChartsLayout>(`results-layout:${keptAs}`, "grid");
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
        onChange={({ quantity, field, view, height, colourBy }) => setOverview((now) => ({
          ...now, ...(quantity !== undefined && { quantity }), ...(field !== undefined && { field }), ...(view !== undefined && { view }),
          ...(height !== undefined && { height }), ...(colourBy !== undefined && { colourBy }),
        }))}
        size={{ span: GRID_COLUMNS, height: overview.height }} widens={false}
        overview={{ open: overview.open, onOpen: (open) => setOverview((now) => ({ ...now, open })) }} />
      <Group justify="space-between">
        <Title order={4}>Charts</Title>
        <Group gap="sm">
          <Group gap={6}>
            <Text size="xs">Layout</Text>
            {/* A layout sizes every chart: those resized are put back to it. */}
            <SegmentedControl size="xs" aria-label="Charts laid out as" value={layout}
              onChange={(next) => { setLayout(next as ChartsLayout); setCharts((now) => now.map((each) => ({ ...each, span: null, height: null }))); }}
              data={Object.entries(LAYOUTS).map(([value, { label }]) => ({ value, label }))} />
          </Group>
          <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>Add chart</Button>
        </Group>
      </Group>
      {charts.length === 0 && <Text size="sm" c="dimmed">No other chart: add one to see more of what the analyses measured.</Text>}
      {/* Each chart zooms alone: charts of different quantities and places share no range. */}
      <Box style={{ display: "grid", gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`, gap: "var(--mantine-spacing-md)" }}>
        {charts.map((spec, index) => (
          <Chart key={spec.id} spec={spec} asking={asking} onChange={(next) => change(spec.id, next)} size={sizeOf(spec, layout)} widens inList={{
            first: index === 0, last: index === charts.length - 1,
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

/** A chart of the list's: where it stands in it, and how it is moved, duplicated and removed. */
interface InList {
  first: boolean;
  last: boolean;
  onRemove: () => void;
  onMove: (by: number) => void;
  onDuplicate: () => void;
}

/** One chart: of the list (`inList`), or the overview (`overview`: its quantity picked in its title, folded away).
 * Drawn at `size`; resized by its corner, wider or narrower only where it `widens`. */
function Chart({ spec, asking, onChange, size, widens, inList, overview }: {
  spec: ChartSpec; asking: ChartsAsking; onChange: (next: Partial<ChartSpec>) => void; size: ChartSize; widens: boolean;
  inList?: InList; overview?: { open: boolean; onOpen: (open: boolean) => void };
}) {
  const box = useRef<HTMLDivElement>(null);
  const resize = useResize(box, size, widens, (next) => onChange(next));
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
  const { options: colours, first: firstColour } = asking.colouring;
  const colourBy = spec.colourBy && colours.some((each) => each.value === spec.colourBy) ? spec.colourBy : firstColour;
  // Only lines are coloured by a setting: through training as lines, and how far it moved.
  const coloured = colours.length > 1 && ((spec.kind === "through" && view === "lines") || spec.kind === "moved");
  const chartAsking: Asking | null = quantity && field && checkpoints.length > 0
    ? { ...asking, quantity, entry: spec.entry, field, shown, isShown, checkpoints, colourBy } : null;
  const layable = useMemo(() => layableSettings(asking.settings), [asking.settings]);
  const laidOut: LaidOut | null = spec.laidOut ?? (layable.length >= 2 ? { rows: layable[0]!.name, columns: layable[1]!.name, fixed: {} } : null);
  return (
    <Box ref={box} role="region" aria-label={overview ? `Overview: ${title}` : title} p="sm" data-span={size.span}
      style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8, gridColumn: `span ${size.span}`, minWidth: 0, position: "relative" }}>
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
                <Menu.Item disabled={spec.span === null && spec.height === null} onClick={() => onChange({ span: null, height: null })}>Size as the layout</Menu.Item>
                <Menu.Item onClick={inList.onDuplicate}>Duplicate</Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <ActionIcon variant="subtle" size="sm" aria-label={`Remove ${title}`} onClick={inList.onRemove}><IconX size={16} /></ActionIcon>
          </Group>}
        </Group>
        {(!overview || overview.open) && <FigureHeight height={size.height}>
        {quantity && (
          <Group gap="sm">
            {spec.kind === "through" && (
              <SegmentedControl size="xs" aria-label={`${title}: shown as`} value={view} onChange={(value) => onChange({ view: value as ThroughView })}
                data={[{ value: "lines", label: "Lines" }, { value: "grid", label: "Grid" }, { value: "numbers", label: "Numbers" }]} />
            )}
            {coloured && (
              <Select size="xs" aria-label={`${title}: colour lines by`} w={170} allowDeselect={false} data={colours} value={colourBy}
                leftSection={<Text size="xs" c="dimmed" pl={6}>colour</Text>} leftSectionWidth={52}
                onChange={(value) => value !== null && onChange({ colourBy: value })} />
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
                    onAxes={(next) => onChange({ against: next, quantity: valueOf(next.x, asking.quantities).quantity })} />
                  : spec.kind === "spread" ? <Spread asking={chartAsking} enabled={seen} view={spec.spreadView ?? "strip"} onView={(next) => onChange({ spreadView: next })} />
                  : laidOut ? <OverSettings key={asking.base.along} asking={chartAsking} enabled={seen} laidOut={laidOut} onLaidOut={(next) => onChange({ laidOut: next })} />
                    : <Text size="sm" c="dimmed">The analyses shown differ in fewer than two settings.</Text>}
        </FigureHeight>}
      </Stack>
      {(!overview || overview.open) && <ResizeHandle label={`Resize ${overview ? "the overview" : title}`} {...resize} />}
    </Box>
  );
}

/** How a chart in `box`, drawn at `size`, is resized: dragged by its corner, its span the one nearest its
 * width (where it `widens`) and its figures' height in steps; or a step at a time by the keys; or put back
 * to its layout's size. Each change is told as the chart's own size. */
function useResize(box: React.RefObject<HTMLElement | null>, size: ChartSize, widens: boolean, onSize: (own: Partial<OwnSize>) => void) {
  const from = useRef<{ width: number; height: number; grid: number; gap: number } | null>(null);
  const told = useRef<OwnSize | null>(null);
  const heightNow = () => size.height ?? (box.current && drawnHeightIn(box.current)) ?? 300;
  const tell = (own: OwnSize) => {
    if (told.current?.span === own.span && told.current.height === own.height) return;
    told.current = own;
    onSize(own);
  };
  return {
    onStart: () => {
      const element = box.current;
      const grid = element?.parentElement;
      told.current = { span: size.span, height: size.height };
      from.current = {
        width: element?.getBoundingClientRect().width ?? 0, height: heightNow(),
        grid: grid?.getBoundingClientRect().width ?? 0, gap: grid ? Number.parseFloat(getComputedStyle(grid).columnGap) || 0 : 0,
      };
    },
    onDrag: (across: number, down: number) => {
      const start = from.current;
      if (!start) return;
      const span = widens && start.grid > 0 ? spanNear(start.width + across, start.grid, start.gap) : size.span;
      tell({ span, height: heightNear(start.height + down) });
    },
    onEnd: () => { from.current = null; },
    onStep: (across: -1 | 0 | 1, down: -1 | 0 | 1) => {
      told.current = null;
      onSize({
        ...(across !== 0 && widens && { span: spanStep(size.span, across) }),
        ...(down !== 0 && { height: heightStep(heightNow(), down) }),
      });
    },
    onReset: () => onSize({ span: null, height: null }),
  };
}

/** Choosing a chart: what was measured (a quantity, or one entry of a quantity with an axis), then what to show of it. */
/** What the dialog offers to show: a chart kind, or one entry of a quantity with an axis through training, over
 * two settings or against another value. */
/** A chart added by its axes: across (x), then up (y) of those that go with it, then a third (z) where one can
 * be; only what makes a chart can be added (`chartAxes`). */
function AddChart({ opened, quantities, settings, onClose, onAdd }: {
  opened: boolean; quantities: AnalysisQuantity[]; settings: AnalysisSetting[]; onClose: () => void; onAdd: (spec: ChartSpec) => void;
}) {
  const axes = useMemo(() => ({ quantities, settings: layableSettings(settings) }), [quantities, settings]);
  const [xKey, setX] = useState<string | null>(null);
  const [yKey, setY] = useState<string | null>(null);
  const [zKey, setZ] = useState<string | null>(null);
  const xs = xChoices(axes);
  const x = xs.find((each) => each.key === xKey) ?? null;
  const ys = x ? yChoices(x.axis, axes) : [];
  const y = ys.find((each) => each.key === yKey) ?? null;
  const zs = x && y ? zChoices(x.axis, y.axis, axes) : [];
  // A third that can be only one thing is that thing.
  const z = zs.find((each) => each.key === zKey) ?? (x && y && needsZ(x.axis, y.axis) && zs.length === 1 ? zs[0]! : null);
  const made = x ? chartOf(x.axis, y?.axis ?? null, z?.axis ?? null, axes) : null;
  const spec: ChartSpec | null = made && { id: "", view: null, field: null, kept: null, span: null, height: null, laidOut: null, against: null, ...made };
  const grouped = (choices: AxisChoice[]) => [...new Set(choices.map((each) => each.group))]
    .map((group) => ({ group, items: choices.filter((each) => each.group === group).map((each) => ({ value: each.key, label: each.label })) }));
  const close = () => { setX(null); setY(null); setZ(null); onClose(); };
  return (
    <Modal opened={opened} onClose={close} title="Add a chart" size="lg">
      <Stack gap="sm">
        <Select label="Across (x)" aria-label="Across (x)" placeholder="pick what goes across" searchable value={xKey} data={grouped(xs)}
          onChange={(next) => { setX(next); setY(null); setZ(null); }} />
        {x && ys.length > 0 && (
          <Select label={needsY(x.axis) ? "Up (y)" : "Up (y), or nothing: its spread"} aria-label="Up (y)" searchable clearable={!needsY(x.axis)}
            placeholder={needsY(x.axis) ? "pick what goes up" : "nothing: how its values spread"} value={yKey} data={grouped(ys)}
            onChange={(next) => { setY(next); setZ(null); }} />
        )}
        {x && y && zs.length > 0 && (
          <Select label={needsZ(x.axis, y.axis) ? "Third (z)" : "Third (z), or nothing"} aria-label="Third (z)" searchable
            clearable={!needsZ(x.axis, y.axis)} placeholder={needsZ(x.axis, y.axis) ? "pick the third" : "nothing: two axes"}
            value={z?.key ?? null} data={grouped(zs)} onChange={setZ} />
        )}
        <Text size="sm" c={spec ? undefined : "dimmed"} aria-label="The chart chosen">
          {spec ? `Chart: ${chartTitle(spec, quantities.find((each) => each.name === spec.quantity))}` : x ? "Pick what goes with it to make a chart." : "Pick what goes across first."}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>Cancel</Button>
          <Button disabled={!spec} onClick={() => { if (spec) { onAdd({ ...spec, id: newId() }); close(); } }}>Add</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
