/** The results page's charts: the overview (the tree of what was recorded, `ValuesTree`, and a chart of each of its
 * leaves clicked), then a list of charts, each its encoding (what
 * x, y, z and color hold: a coordinate or a measure each; which encodings make a chart, and of what form, the core
 * says), of the checkpoints selected on the tree or of those it is frozen to. Charts are added
 * and edited (`ChartEditor`), removed, moved and duplicated; laid out in a grid (`chartGrid`), each
 * resized by its corner or reset to the layout's size. Each zooms alone. A chart asks for its data only once it has
 * come into view. Kept per page tab, like the tree. */

import { ActionIcon, Box, Button, Group, Menu, SegmentedControl, Select, Stack, Text, Title } from "@mantine/core";
import { IconChevronDown, IconChevronUp, IconDots, IconPlus, IconX } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { type AnalysisQuantity, useAnalysis } from "../../api/analysis";
import { useDomainPost } from "../../api/hooks";
import type { ChartField } from "../../api/presentation";
import { drawnHeightIn, FigureHeight, opensAsGrid, PLACE_ALONG_TRAINING } from "../../ui/figures";
import { ResizeHandle } from "../../ui/ResizeHandle";
import { useKept } from "../../ui/kept";
import { plural } from "../missions/describe";
import { ChartEditor } from "./ChartEditor";
import { byCombine, type ChartEncoding, chartTitle, coordinateNames, SLOT_NAMES, valuesOf } from "./chartEncoding";
import { CombineControl, hasValuePerAnalysis, noValueReason } from "./CombineControl";
import { leafEncoding, leavesOf, placesOf } from "./recordedValues";
import { type Asking, type ChartChoices, EncodedChart, type ThroughView } from "./ResultsSections";
import { ValuesTree } from "./ValuesTree";
import { type AnalysedTree, checkpointsOf, keptSelection, shownOf } from "./analysedTree";
import { type ChartSize, type ChartsLayout, GRID_COLUMNS, heightNear, heightStep, LAYOUTS, type OwnSize, sizeOf, spanNear, spanStep } from "./chartGrid";

export interface ChartSpec {
  /** Unique among the page's charts. */
  id: string;
  /** What each channel holds. */
  encoding: ChartEncoding;
  /** What it holds at one value, averages over and counts in bins. */
  choices: ChartChoices;
  /** A quantity through training: as lines, a grid or its numbers (null: by how many runs and places are shown). */
  view: ThroughView | null;
  /** Lines whose colour is not selected: coloured by this setting (null or one no longer offered: the first offered). */
  colourBy?: string | null;
  /** The checkpoints it keeps as its own, by checkpoint key (null: those selected on the tree). */
  kept: string[] | null;
  /** How many of the grid's columns it spans (null: as its layout says). */
  span: number | null;
  /** How tall its figures are, in pixels (null: as its layout says). */
  height: number | null;
}

/** What every chart is asked with: the page's choices; what the analyses measured; the tree of runs and the
 * checkpoints selected on it (a chart frozen to its own selection, are of that tree too). */
export type ChartsAsking = Omit<Asking, "shown" | "checkpoints"> & {
  quantities: AnalysisQuantity[];
  /** The tables recorded: no measure of a chart, read on each analysis's own page. */
  tables: string[];
  tree: AnalysedTree;
  selected: ReadonlySet<string>;
  /** What a chart's lines can be coloured by (each a setting), and what they are at first. */
  colouring: { options: { value: string; label: string }[]; first: string | null };
};

const NO_CHOICES: ChartChoices = { held: {}, averaged: [], bins: null };

/** Where charts are laid out. */
const GRID = { display: "grid", gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`, gap: "var(--mantine-spacing-md)" } as const;

let made = 0;
const newId = () => `chart-${Date.now().toString(36)}-${(made += 1)}`;

/** The overview: the tree of what was recorded, never removed, with the charts of its leaves clicked; open, or folded away. */
interface Overview {
  open: boolean;
  /** Each its leaf's name (`id`) and how it is looked at; what it holds is the leaf's (`leafEncoding`). */
  charts: Pick<ChartSpec, "id" | "view" | "height" | "colourBy" | "choices">[];
}

const leafChart = (name: string): Overview["charts"][number] => ({ id: name, view: null, height: null, colourBy: null, choices: NO_CHOICES });

/** The overview a page opens with: its first quantity that is not only a weight of others, one with a value per
 * run before one without, charted; a dict is read on the tree, none of its entries before the others. */
function firstOverview(quantities: AnalysisQuantity[]): Overview {
  const own = quantities.filter((each) => each.weighs.length === 0);
  const quantity = own.find(hasValuePerAnalysis) ?? own[0] ?? quantities[0];
  return { open: true, charts: quantity && quantity.kind !== "family" ? [leafChart(quantity.name)] : [] };
}

/** Charts kept before a chart was its encoding (each a kind of chart) are not charts any more. */
function isChart(spec: Partial<ChartSpec>): spec is ChartSpec {
  return typeof spec.encoding === "object" && spec.encoding !== null;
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
  const [overview, setOverview] = useKept<Overview>(`results-recorded:${keptAs}`, () => firstOverview(asking.quantities));
  const [keptCharts, setCharts] = useKept<ChartSpec[]>(`results-charts:${keptAs}`, () => []);
  const charts = useMemo(() => keptCharts.filter(isChart), [keptCharts]);
  const [layout, setLayout] = useKept<ChartsLayout>(`results-layout:${keptAs}`, "grid");
  const [adding, setAdding] = useState(false);
  // What the analyses offer to chart: asked once for every chart.
  const offered = useAnalysis("/api/v1/presentation/analysis/chart-fields",
    { params: { query: { mission: asking.base.mission, seed_groups: asking.base.seed_groups, analysis: asking.base.analysis } } }, { running: asking.running });
  const fields = offered.data?.fields;
  const names = useMemo(() => coordinateNames(asking.base.along, asking.settings), [asking.base.along, asking.settings]);
  const leaves = useMemo(() => leavesOf(asking.quantities), [asking.quantities]);
  const clicked = overview.charts.flatMap((chart) => leaves.filter((leaf) => leaf.name === chart.id).map((leaf) => ({ leaf, chart })));
  const checkpoints = useMemo(() => checkpointsOf(asking.selected, asking.tree), [asking.selected, asking.tree]);
  const onePlace = placesOf(checkpoints, asking.analyses, asking.base.along).size === 1;
  const change = (id: string, next: Partial<ChartSpec>) => setCharts((now) => now.filter(isChart).map((each) => (each.id === id ? { ...each, ...next } : each)));
  const move = (index: number, by: number) => setCharts((now) => {
    const next = now.filter(isChart);
    const [taken] = next.splice(index, 1);
    next.splice(Math.max(0, Math.min(next.length, index + by)), 0, taken!);
    return next;
  });
  return (
    <Stack gap="sm" aria-label="Charts" role="region">
      <Group justify="space-between">
        <Title order={4}>Recorded values</Title>
        <ActionIcon variant="subtle" size="sm" aria-label={overview.open ? "Collapse recorded values" : "Expand recorded values"} aria-expanded={overview.open}
          onClick={() => setOverview((now) => ({ ...now, open: !now.open }))}>
          {overview.open ? <IconChevronUp size={16} /> : <IconChevronDown size={16} />}
        </ActionIcon>
      </Group>
      {overview.open && (
        <>
          <ValuesTree name={asking.base.mission.length === 1 ? asking.base.mission[0]! : asking.base.analysis ?? "recorded"} leaves={leaves}
            asking={{ base: asking.base, checkpoints, running: asking.running }} keptAs={keptAs}
            chosen={new Set(overview.charts.map((each) => each.id))}
            onLeaf={(name) => setOverview((now) => ({ ...now, charts: now.charts.some((each) => each.id === name)
              ? now.charts.filter((each) => each.id !== name) : [...now.charts, leafChart(name)] }))} />
          {asking.tables.length > 0 && (
            <Text size="xs" c="dimmed">Tables recorded, shown on each analysis's own page: {asking.tables.join(", ")}</Text>
          )}
          {clicked.length > 0 && (
            <Box style={GRID}>
              {clicked.map(({ leaf, chart }) => (
                <Chart key={leaf.name} spec={{ ...chart, encoding: leafEncoding(leaf, onePlace), kept: null, span: null }} asking={asking} fields={fields} names={names}
                  onChange={({ view, height, colourBy, choices }) => setOverview((now) => ({ ...now, charts: now.charts.map((each) => (each.id !== leaf.name ? each : {
                    ...each, ...(view !== undefined && { view }), ...(height !== undefined && { height }), ...(colourBy !== undefined && { colourBy }), ...(choices && { choices }) })) }))}
                  size={{ span: clicked.length === 1 ? GRID_COLUMNS : GRID_COLUMNS / 2, height: chart.height }} widens={false}
                  overview={{ onRemove: () => setOverview((now) => ({ ...now, charts: now.charts.filter((each) => each.id !== leaf.name) })) }} />
              ))}
            </Box>
          )}
        </>
      )}
      <Group justify="space-between">
        <Title order={4}>Charts</Title>
        <Group gap="sm">
          <Group gap={6}>
            <Text size="xs">Layout</Text>
            {/* A layout sizes every chart: those resized are put back to it. */}
            <SegmentedControl size="xs" aria-label="Layout" value={layout}
              onChange={(next) => { setLayout(next as ChartsLayout); setCharts((now) => now.filter(isChart).map((each) => ({ ...each, span: null, height: null }))); }}
              data={Object.entries(LAYOUTS).map(([value, { label }]) => ({ value, label }))} />
          </Group>
          <Button size="xs" leftSection={<IconPlus size={14} />} disabled={!fields} onClick={() => setAdding(true)}>Add chart</Button>
        </Group>
      </Group>
      {offered.error && <Text size="sm" c="red">What the analyses measured could not be read: {offered.error.message}</Text>}
      {charts.length === 0 && <Text size="sm" c="dimmed">No charts yet: Add chart plots any metric.</Text>}
      {/* Each chart zooms alone: charts of different quantities and places share no range. */}
      <Box style={GRID}>
        {charts.map((spec, index) => (
          <Chart key={spec.id} spec={spec} asking={asking} fields={fields} names={names} onChange={(next) => change(spec.id, next)} size={sizeOf(spec, layout)} widens inList={{
            first: index === 0, last: index === charts.length - 1,
            onRemove: () => setCharts((now) => now.filter((each) => isChart(each) && each.id !== spec.id)), onMove: (by) => move(index, by),
            onDuplicate: () => setCharts((now) => { const kept = now.filter(isChart); return [...kept.slice(0, index + 1), { ...spec, id: newId() }, ...kept.slice(index + 1)]; }),
          }} />
        ))}
      </Box>
      {adding && fields && (
        <ChartEditor opened title="Add chart" done="Add" fields={fields} quantities={asking.quantities} names={names} initial={{}} onClose={() => setAdding(false)}
          onDone={(encoding) => {
            setCharts((now) => [...now.filter(isChart), { id: newId(), encoding, choices: NO_CHOICES, view: null, kept: null, span: null, height: null }]);
            setAdding(false);
          }} />
      )}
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

/** One chart: of the list (`inList`: its encoding edited), or of a leaf of the overview's tree (`overview`: removed as the leaf clicked again). Drawn at `size`; resized by its corner, wider or narrower only
 * where it `widens`. */
function Chart({ spec, asking, fields, names, onChange, size, widens, inList, overview }: {
  spec: ChartSpec; asking: ChartsAsking; fields: ChartField[] | undefined; names: ReadonlyMap<string, string>; onChange: (next: Partial<ChartSpec>) => void; size: ChartSize; widens: boolean;
  inList?: InList; overview?: { onRemove: () => void };
}) {
  const box = useRef<HTMLDivElement>(null);
  const resize = useResize(box, size, widens, (next) => onChange(next));
  const seen = useSeen(box);
  const [editing, setEditing] = useState(false);
  // Every measure is read by its quantity's combine strategy: none names a value of its own.
  const encoding = useMemo(() => byCombine(spec.encoding), [spec.encoding]);
  const check = useDomainPost("/api/v1/presentation/chart-check", fields ? { fields: { fields }, placed: encoding } : null);
  const checked = check.data;
  const selection = useMemo(() => (spec.kept ? keptSelection(spec.kept, asking.tree) : asking.selected), [spec.kept, asking.tree, asking.selected]);
  const shown = useMemo(() => shownOf(selection, asking.tree), [selection, asking.tree]);
  const checkpoints = useMemo(() => checkpointsOf(selection, asking.tree), [selection, asking.tree]);
  const title = chartTitle(encoding, names);
  const count = asking.analyses.filter((each) => shown.has(each.key)).length;
  const through = checked?.complete ? valuesOf(checked) : null;
  // At one place along training there is no line to draw: the numbers, a row per run.
  const places = placesOf(checkpoints, asking.analyses, asking.base.along);
  const view: ThroughView = through ? spec.view ?? (places.size === 1 ? "numbers" : opensAsGrid(count) ? "grid" : "lines") : "lines";
  const lines = checked?.form === "lines" || checked?.form === "categories";
  const { options: colours, first: firstColour } = asking.colouring;
  const colourBy = spec.colourBy && colours.some((each) => each.value === spec.colourBy) ? spec.colourBy : firstColour;
  // Lines are coloured by a setting where their colour is not selected.
  const coloured = colours.length > 1 && lines && view === "lines" && !encoding.colour;
  // One measure: its value of each analysis chosen on the chart.
  const measured = SLOT_NAMES.filter((slot) => encoding[slot]?.measure);
  const only = measured.length === 1 ? measured[0]! : null;
  const measure = only ? encoding[only]!.measure! : null;
  const quantity = measure ? asking.quantities.find((each) => each.name === measure.quantity) : undefined;
  const weights = useMemo(() => asking.quantities.filter((each) => each.kind === "scalar").map((each) => each.name), [asking.quantities]);
  /** Its quantities, each once. */
  const combinable = asking.quantities.filter((each) => measured.some((slot) => encoding[slot]!.measure!.quantity === each.name));
  // The measures with no value per run (no combine, or concat): the chart waits on their strategy.
  const unvalued = measured.flatMap((slot) => {
    const found = asking.quantities.find((each) => each.name === encoding[slot]!.measure!.quantity);
    return found && noValueReason(found) ? [found] : [];
  }).filter((each, index, all) => all.indexOf(each) === index);
  const chartAsking: Asking | null = checkpoints.length > 0
    ? { base: asking.base, analyses: asking.analyses, shown, checkpoints, settings: asking.settings, order: asking.order, running: asking.running } : null;
  // A checkpoint it was held at and that is selected no more: held at the last again.
  const { [PLACE_ALONG_TRAINING]: heldAt, ...heldElse } = spec.choices.held;
  const choices = typeof heldAt === "number" && ![...places].some((each) => Math.abs(each - heldAt) < 1e-9) ? { ...spec.choices, held: heldElse } : spec.choices;
  return (
    <Box ref={box} role="region" aria-label={overview ? `Overview: ${title}` : title} p="sm" data-span={size.span}
      style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8, gridColumn: `span ${size.span}`, minWidth: 0, position: "relative" }}>
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap" align="center">
          <Text fw={600} size="sm" style={{ overflowWrap: "anywhere" }}>{title}</Text>
          {overview && <ActionIcon variant="subtle" size="sm" aria-label={`Remove ${title}`} onClick={overview.onRemove}><IconX size={16} /></ActionIcon>}
          {inList && <Group gap={4} wrap="nowrap">
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <ActionIcon variant="subtle" size="sm" aria-label={`More for ${title}`}><IconDots size={16} /></ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item disabled={!fields} onClick={() => setEditing(true)}>Edit chart…</Menu.Item>
                {spec.kept
                  ? <Menu.Item onClick={() => onChange({ kept: null })}>Follow selection</Menu.Item>
                  : <Menu.Item onClick={() => onChange({ kept: [...asking.selected].filter((key) => asking.tree.selectable.has(key)) })}>Freeze to this selection</Menu.Item>}
                <Menu.Item disabled={inList.first} onClick={() => inList.onMove(-1)}>Move up</Menu.Item>
                <Menu.Item disabled={inList.last} onClick={() => inList.onMove(1)}>Move down</Menu.Item>
                <Menu.Item disabled={spec.span === null && spec.height === null} onClick={() => onChange({ span: null, height: null })}>Reset size</Menu.Item>
                <Menu.Item onClick={inList.onDuplicate}>Duplicate</Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <ActionIcon variant="subtle" size="sm" aria-label={`Remove ${title}`} onClick={inList.onRemove}><IconX size={16} /></ActionIcon>
          </Group>}
        </Group>
        <FigureHeight height={size.height}>
        {checked?.complete && (
          <Group gap="sm">
            {through && (
              <SegmentedControl size="xs" aria-label={`${title}: view`} value={view} onChange={(value) => onChange({ view: value as ThroughView })}
                data={[{ value: "lines", label: "Lines" }, { value: "grid", label: "Heatmap" }, { value: "numbers", label: "Table" }]} />
            )}
            {coloured && (
              <Select size="xs" aria-label={`${title}: color by`} w={170} allowDeselect={false} data={colours} value={colourBy}
                leftSection={<Text size="xs" c="dimmed" pl={6}>color</Text>} leftSectionWidth={52}
                onChange={(value) => value !== null && onChange({ colourBy: value })} />
            )}
            {unvalued.length === 0 && combinable.map((each) => (
              <CombineControl key={each.name} quantity={each} weights={weights} labelled={combinable.length > 1 ? "named" : true} />
            ))}
          </Group>
        )}
        {spec.kept && (
          <Group gap={6}>
            <Text size="xs" c="dimmed">frozen to {plural(checkpoints.length, "checkpoint")} of {plural(count, "run")}; the tree's selection does not change it</Text>
            <Button size="compact-xs" variant="subtle" onClick={() => onChange({ kept: null })}>Follow selection</Button>
          </Group>
        )}
        {check.error ? <Text size="sm" c="red">This chart cannot be drawn: {check.error.message}</Text>
          : !checked ? <Text size="sm" c="dimmed">{fields ? " " : "Reading what the analyses measured…"}</Text>
          : !checked.complete ? <Text size="sm" c="dimmed">Not a chart yet: {checked.reason}. Edit chart… to fix it.</Text>
          : unvalued.length > 0 ? (
            <Stack gap={6}>
              {unvalued.map((each) => (
                <Group key={each.name} gap="sm">
                  <Text size="sm" c="dimmed">{noValueReason(each)}</Text>
                  <CombineControl quantity={each} weights={weights} />
                </Group>
              ))}
            </Stack>
          )
          : !chartAsking ? <Text size="sm" c="dimmed">None of the checkpoints this chart is frozen to is analysed any more: follow selection.</Text>
          : <EncodedChart asking={chartAsking} check={checked} encoding={encoding} choices={choices} view={view} colourBy={colourBy} names={names}
              label={title} enabled={seen} axes={quantity?.axes} onChoices={(next) => onChange({ choices: { ...choices, ...next } })} />}
        </FigureHeight>
      </Stack>
      <ResizeHandle label={`Resize ${title}`} {...resize} />
      {editing && fields && (
        <ChartEditor opened title="Edit chart" done="Apply" fields={fields} quantities={asking.quantities} names={names} initial={encoding}
          onClose={() => setEditing(false)} onDone={(next) => { onChange({ encoding: next, choices: NO_CHOICES, view: null }); setEditing(false); }} />
      )}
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
