/** A graph drawn as moving dots and lines, with its controls. In one row
 * above it: the search (matches lit, the rest dimmed), the states lit (the
 * rest dimmed or hidden), how far a local graph reaches, the kinds shown,
 * **View** (the rings, every name or only the hovered one's, tiers, on
 * circles round each ring's middle, and lone dots) and Graph | List. On the
 * drawing: zoom, everything in sight and the forces at its top right, and at its bottom left the legend (how dots are
 * coloured, each colour hiding or showing its dots), which folds. The
 * choices are kept in this browser under the graph's settings name
 * (`settings.ts`); the search, the states lit and the selection are not.
 * Selecting a dot opens the feature's side panel; double-clicking it opens
 * it. A feature gives the graph, its style, its settings name and its
 * panel: nothing else. */

import { ActionIcon, Alert, Box, Button, Checkbox, Chip, ColorSwatch, Group, Menu, Paper, Popover, SegmentedControl,
  Select, Slider, Stack, Switch, Table, Text, TextInput, Tooltip, VisuallyHidden } from "@mantine/core";
import { IconAdjustments, IconChevronDown, IconChevronUp, IconEye, IconFocusCentered, IconSearch, IconZoomIn, IconZoomOut } from "@tabler/icons-react";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";

import { useFillHeight } from "../useFillHeight";

import { Drawing } from "./Drawing";
import { Pills, StateFilter } from "./Pills";
import { LINE_DASHES, NEON_LOOK } from "./look";
import { drawnGraph, type Graph, type GraphNode, type GraphReading, type GraphStyle, type LineKind, ringKindColours, type StateCount } from "./model";
import { lessMotion } from "./renderers/neon";
import type { GraphDrawingView } from "./renderers/renderer";
import type { Forces } from "./scene";
import { DEPTHS, defaultSettings, FORCE_CONTROLS, type GraphSettings, useGraphSettings, useHiddenStates } from "./settings";

/** What a side panel may do: unselect its node, or select another (by its id). */
export interface PanelActions {
  close: () => void;
  select: (id: string) => void;
}

export interface NetworkGraphProps {
  graph: Graph;
  style: GraphStyle;
  /** What the drawing is called (said to screen readers, and over the list). */
  label: string;
  /** The name its settings are kept under in this browser (`naavik.graphs.<name>`): graphs given one name share them. */
  settingsName: string;
  /** The drawing's height; "fill": what is left of the page below it. */
  height: number | string;
  /** What the side panel shows for the selected node; none: no side panel. */
  panel?: (node: GraphNode, actions: PanelActions) => ReactNode;
  /** Called when a dot (or a row of the list) is opened. */
  onOpen?: (node: GraphNode) => void;
  /** The dot or ring a node opened from the drawing is zoomed into first (Home: a mission's ring), then opened; null:
   * opened at once. Never when the reader asked for less motion. */
  zoomInto?: (node: GraphNode) => string | null;
  /** A local graph: only the dots up to a depth (1 at first, the reader may change it) from these. */
  around?: string[];
  /** The dot (or ring) of the page the reader is at, and the dots of those they have been at: marked. */
  here?: string | null;
  visited?: string[];
  /** The settings name the states it hides are kept under, shared with that graph (the map hides what Home hides);
   * none: its own. */
  hideAs?: string;
  /** The dots lit by what the page picked (Home: lit tags' selections), each with the colours of the glow round it,
   * the rest dimmed; null or none: none picked (`GraphReading.spotlight`). */
  spotlight?: ReadonlyMap<string, readonly string[]> | null;
  /** The page's own controls, before the kinds and the view (Home: its tags). */
  controls?: ReactNode;
  /** The dot selected, when the page says it (what is picked beside the graph selects its dot; null: none); none
   * given: the graph's own, as the reader selects. `onSelected`: told each selection the reader makes. */
  selected?: string | null;
  onSelected?: (id: string | null) => void;
  /** The dots the page says are picked (Home: to compare them), by id: each wears a ring of its own and its name, and
   * its row of the list says so. A page that picks by a click takes it as the selection told (`onSelected`). None
   * given: none. */
  picked?: ReadonlySet<string>;
}

const NONE: string[] = [];

/** How long the view glides into what is zoomed into before opening it (the renderer's glide). */
const ZOOM_INTO_MS = 450;

/** A see-through background for what is laid over the drawing. */
const OVER_DRAWING = { background: "color-mix(in srgb, var(--mantine-color-body) 82%, transparent)", zIndex: 1 } as const;

export function NetworkGraph({ graph, style, label, settingsName, height, panel, onOpen, zoomInto, around, here = null, visited = NONE, hideAs,
  spotlight = null, controls, selected: selectedGiven, onSelected, picked }: NetworkGraphProps) {
  const [settings, changeSettings, resetSettings] = useGraphSettings(settingsName, style);
  const [hiddenStates, hideStates] = useHiddenStates(hideAs ?? settingsName, style);
  const [search, setSearch] = useState("");
  const [states, setStates] = useState<string[]>(NONE);
  const [selectedHere, setSelected] = useState<string | null>(null);
  const selected = selectedGiven === undefined ? selectedHere : selectedGiven;
  const [aroundIds] = useState(around ?? null);
  const reading = useMemo<GraphReading>(() => {
    const { depth, legendFolded: _, ...kept } = settings;
    return { ...kept, hiddenStates, search, states, selected, here, visited, spotlight,
      around: aroundIds && { ids: aroundIds, depth }, ...(picked ? { picked } : {}) };
  }, [settings, hiddenStates, search, states, selected, here, visited, aroundIds, spotlight, picked]);
  const [shownAs, setShownAs] = useState<"graph" | "list">("graph");
  /** The search and the selection are this visit's; every other choice is a setting, kept. */
  const change = (next: Partial<Omit<GraphReading, "states" | "here" | "visited" | "spotlight" | "picked">>) => {
    const { search: nextSearch, selected: nextSelected, around: nextAround, hiddenStates: nextHidden, ...kept } = next;
    if (nextSearch !== undefined) setSearch(nextSearch);
    if (nextHidden !== undefined) hideStates(nextHidden);
    if ("selected" in next) { setSelected(nextSelected ?? null); onSelected?.(nextSelected ?? null); }
    const depth = nextAround ? { depth: nextAround.depth } : {};
    if (Object.keys(kept).length > 0 || nextAround) changeSettings({ ...kept, ...depth });
  };
  const drawing = useMemo(() => {
    try {
      return { drawn: drawnGraph(graph, style, reading), refused: null };
    } catch (error) {
      return { drawn: null, refused: error instanceof Error ? error.message : String(error) };
    }
  }, [graph, style, reading]);
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const selectedNode = selected === null ? undefined : byId.get(selected);
  const view = useRef<GraphDrawingView | null>(null);
  const row = useRef<HTMLDivElement | null>(null);
  const filled = useFillHeight(row, height === "fill");
  const shownHeight = height === "fill" ? filled ?? FILL_AT_FIRST : height;
  const open = (id: string) => { const node = byId.get(id); if (node) onOpen?.(node); };
  // Opened from the drawing: zoomed into first, where asked (the view glides there), then opened.
  const openFromDrawing = (id: string) => {
    const node = byId.get(id);
    const into = node && zoomInto ? zoomInto(node) : null;
    if (!node || into === null || !view.current || lessMotion()) { open(id); return; }
    view.current.focus(into, []);
    window.setTimeout(() => onOpen?.(node), ZOOM_INTO_MS);
  };
  // A graph its style does not cover is a mistake in the control room, said where the graph would be.
  if (drawing.refused !== null) {
    return <Alert color="red" title="This graph cannot be drawn" role="alert">{drawing.refused}</Alert>;
  }
  const { drawn } = drawing;
  const colourBy = Object.keys(style.colourings).length > 1 && (
    <Select size="xs" w={170} aria-label="Colour by" data={Object.keys(style.colourings).map((name) => ({ value: name, label: `Colour by ${name}` }))}
      value={reading.colouring} allowDeselect={false} onChange={(value) => value && change({ colouring: value, hiddenGroups: [] })} />
  );
  const legend = (column: boolean) => drawn.legend.length > 1 && (
    <Pills label="Colours" column={column} pills={drawn.legend.map((group) => ({ ...group, on: !group.hidden, faded: group.hidden,
      hint: group.hidden ? `Show ${group.name}` : `Hide ${group.name}` }))}
      onToggle={(name) => change({
        hiddenGroups: reading.hiddenGroups.includes(name) ? reading.hiddenGroups.filter((each) => each !== name) : [...reading.hiddenGroups, name],
      })} />
  );

  return (
    <Stack gap="xs" aria-label={label} role="group">
      <Group justify="space-between" gap="xs" wrap="wrap" role="group" aria-label="Graph controls">
        <Group gap="xs" wrap="wrap">
          <TextInput size="xs" w={200} placeholder="Search" aria-label="Search the graph" leftSection={<IconSearch size={14} />}
            value={reading.search} onChange={(event) => change({ search: event.currentTarget.value })} />
          <StateFilter states={drawn.states} hidden={reading.hiddenStates} small onChange={setStates} />
        </Group>
        <Group gap="xs">
          {reading.around && (
            <SegmentedControl size="xs" aria-label="How far" value={String(reading.around.depth)}
              data={DEPTHS.map((depth) => ({ value: String(depth), label: `${depth} step${depth > 1 ? "s" : ""}` }))}
              onChange={(value) => change({ around: { ids: reading.around!.ids, depth: Number(value) } })} />
          )}
          {controls}
          <KindsMenu kinds={drawn.kinds} onChange={(kinds) => change({ kinds })} />
          <ViewMenu style={style} settings={settings} reading={reading} states={drawn.states} onChange={change} />
          <SegmentedControl size="xs" aria-label="Shown as" value={shownAs} onChange={(value) => setShownAs(value as "graph" | "list")}
            data={[{ value: "graph", label: "Graph" }, { value: "list", label: "List" }]} />
        </Group>
      </Group>
      {shownAs === "list" && (colourBy || drawn.legend.length > 1) && <Group gap="md" wrap="wrap">{colourBy}{legend(false)}</Group>}
      <Group ref={row} align="stretch" gap="xs" wrap="nowrap">
        <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
          {shownAs === "graph"
            ? (
              <>
                <Drawing scene={drawn.scene} height={shownHeight} label={label} view={view}
                  onSelect={(id) => change({ selected: id })} onOpen={openFromDrawing} />
                <DrawingControls view={view} forces={reading.forces} onForces={(forces) => change({ forces })}
                  onDefaults={() => { resetSettings(); if (hideAs) hideStates([]); }} />
                {(colourBy || drawn.legend.length > 1 || drawn.lineKinds.length > 0) && (
                  <LegendCard colourBy={colourBy} folded={settings.legendFolded} onFold={() => changeSettings({ legendFolded: !settings.legendFolded })}>
                    {legend(true)}
                    {drawn.lineKinds.length > 0 && <LineKey kinds={drawn.lineKinds} />}
                  </LegendCard>
                )}
              </>
            )
            : <NodeList nodes={drawn.nodes} style={style} height={shownHeight} selected={reading.selected} picked={picked}
              onSelect={(id) => change({ selected: id })} onOpen={open} />}
        </div>
        {panel && selectedNode && (
          <Paper withBorder p="sm" w={320} style={{ flexShrink: 0, overflow: "auto", maxHeight: shownHeight }} aria-label="Selected">
            {panel(selectedNode, { close: () => change({ selected: null }), select: (id) => change({ selected: id }) })}
          </Paper>
        )}
      </Group>
      {drawn.nodes.length === 0 && <Text size="sm" c="dimmed">Nothing to show: every kind or group shown is empty or hidden.</Text>}
    </Stack>
  );
}

/** The drawing's height before what is left of the page is measured. */
const FILL_AT_FIRST = 480;

/** The settings of how the graph looks, in a panel: the rings, the states hidden, every name, tiers (in rows or circles),
 * lone dots. Its
 * button has a dot when any is not as it first was. */
function ViewMenu({ style, settings, reading, states, onChange }: {
  style: GraphStyle; settings: GraphSettings; reading: GraphReading; states: StateCount[]; onChange: (change: Partial<GraphReading>) => void;
}) {
  const first = defaultSettings(style);
  const changed = settings.rings.join() !== first.rings.join() || reading.hiddenStates.length > 0
    || (["allNames", "tiers", "lone"] as const).some((key) => settings[key] !== first[key]);
  const hideLabel = useId();
  const ringKinds = Object.keys(style.groupings ?? {});
  const ringColours = ringKindColours(style);
  const ringsLabel = useId();
  // Switched on or off, the kinds on stay in the style's order (outermost first).
  const switched = (kind: string, on: boolean) => ringKinds.filter((each) => (each === kind ? on : reading.rings.includes(each)));
  const hasTiers = Object.values(style.kinds).some((kind) => kind.tier !== undefined);
  return (
    // Kept open with its button scrolled away: it goes with it.
    <Popover position="bottom-end" width={250} shadow="md" hideDetached={false}>
      <Popover.Target>
        <Button size="xs" variant="default" leftSection={<IconEye size={14} />}
          rightSection={changed ? <Box component="span" aria-hidden w={7} h={7} style={{ borderRadius: 4, background: "var(--mantine-primary-color-filled)" }} /> : undefined}>
          View{changed && <>{" "}<VisuallyHidden component="span">(changed)</VisuallyHidden></>}
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm">
          {ringKinds.length > 0 && (
            <Stack gap={6} role="group" aria-labelledby={ringsLabel}>
              <Text id={ringsLabel} size="xs" fw={600}>Rings</Text>
              {ringKinds.map((kind) => (
                <Switch key={kind} size="xs" checked={reading.rings.includes(kind)}
                  // Its kind's colour beside its name: View is the rings' key.
                  label={<Group gap={6} wrap="nowrap" component="span">
                    {(style.ringSwatches?.[kind] ?? [ringColours.get(kind)!]).map((colour) => (
                      <ColorSwatch key={colour} component="span" size={10} color={colour} aria-hidden data-ring-colour={colour} />
                    ))}
                    {style.ringNames?.[kind] ?? kind}
                  </Group>}
                  onChange={(event) => onChange({ rings: switched(kind, event.currentTarget.checked) })} />
              ))}
            </Stack>
          )}
          {states.length > 0 && (
            <Stack gap={6} role="group" aria-labelledby={hideLabel}>
              <Text id={hideLabel} size="xs" fw={600}>Hide</Text>
              <Group gap={6}>
                {states.map((state) => (
                  <Chip key={state.name} size="xs" variant="light" checked={reading.hiddenStates.includes(state.name)}
                    onChange={(hide) => onChange({ hiddenStates: hide ? [...reading.hiddenStates, state.name] : reading.hiddenStates.filter((each) => each !== state.name) })}>
                    {state.name} ({state.count})
                  </Chip>
                ))}
              </Group>
            </Stack>
          )}
          {/* Pills, the label inside each: a switch's label beside it reads as the next one's in a row. */}
          <Group gap={6}>
            <Chip size="xs" variant="light" checked={reading.allNames} onChange={(checked) => onChange({ allNames: checked })}>All names</Chip>
            {hasTiers && (
              <Chip size="xs" variant="light" checked={reading.tiers} onChange={(checked) => onChange({ tiers: checked })}>Tiers</Chip>
            )}
            <Chip size="xs" variant="light" checked={reading.lone} onChange={(checked) => onChange({ lone: checked })}>Lone dots</Chip>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** The legend at the drawing's bottom left: how dots are coloured, and the colours, which fold away. */
/** The relations drawn other than plain: a short line drawn as each is, and what it says. */
function LineKey({ kinds }: { kinds: LineKind[] }) {
  return (
    <Stack gap={2} mt={6} role="list" aria-label="Lines">
      {kinds.map((kind) => (
        <Group key={kind.says} gap={6} wrap="nowrap" role="listitem" aria-label={kind.says}>
          <svg width={26} height={8} aria-hidden data-line-pattern={kind.pattern ?? "solid"} data-line-colour={kind.colour ?? NEON_LOOK.line}>
            <line x1={2} y1={4} x2={24} y2={4} stroke={kind.colour ?? NEON_LOOK.line} strokeWidth={1.5}
              strokeLinecap={kind.pattern && kind.pattern !== "dashed" ? "round" : "butt"}
              strokeDasharray={kind.pattern ? LINE_DASHES[kind.pattern].join(" ") : undefined} />
          </svg>
          <Text size="xs">{kind.says}</Text>
        </Group>
      ))}
    </Stack>
  );
}

function LegendCard({ colourBy, folded, onFold, children }: { colourBy: ReactNode; folded: boolean; onFold: () => void; children: ReactNode }) {
  return (
    <Paper withBorder p={6} radius="sm" aria-label="Legend" role="region"
      style={{ ...OVER_DRAWING, position: "absolute", left: 8, bottom: 8, maxWidth: "min(300px, calc(100% - 16px))", maxHeight: "calc(100% - 56px)",
        overflow: "auto" }}>
      <Group gap={4} wrap="nowrap" mb={folded ? 0 : 6}>
        <Tooltip label={folded ? "Show the colours" : "Fold the colours away"}>
          <ActionIcon size="sm" variant="subtle" aria-label={folded ? "Unfold the legend" : "Fold the legend"} aria-expanded={!folded} onClick={onFold}>
            {folded ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
          </ActionIcon>
        </Tooltip>
        {colourBy || <Text size="xs" fw={600}>Legend</Text>}
      </Group>
      {!folded && children}
    </Paper>
  );
}

function KindsMenu({ kinds, onChange }: { kinds: { kind: string; name: string; count: number; shown: boolean }[];
  onChange: (kinds: string[]) => void }) {
  const shown = kinds.filter((kind) => kind.shown).map((kind) => kind.kind);
  return (
    <Menu closeOnItemClick={false} position="bottom-end">
      <Menu.Target>
        <Button size="xs" variant="default">Shown: {shown.length} of {kinds.length} kinds</Button>
      </Menu.Target>
      <Menu.Dropdown>
        {kinds.map((kind) => (
          <Menu.Item key={kind.kind}>
            <Checkbox size="xs" label={`${kind.name} (${kind.count})`} checked={kind.shown}
              onChange={(event) => onChange(event.currentTarget.checked ? [...shown, kind.kind] : shown.filter((each) => each !== kind.kind))} />
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

/** Zoom, everything in sight and the forces, at the drawing's top right. */
function DrawingControls({ view, forces, onForces, onDefaults }: {
  view: React.RefObject<GraphDrawingView | null>; forces: Forces; onForces: (forces: Forces) => void; onDefaults: () => void;
}) {
  return (
    <Group gap={2} wrap="nowrap" p={2} style={{ ...OVER_DRAWING, position: "absolute", top: 6, right: 6, borderRadius: "var(--mantine-radius-sm)" }}>
      <Tooltip label="Zoom in"><ActionIcon size="sm" variant="subtle" aria-label="Zoom in" onClick={() => view.current?.zoomBy(1.4)}><IconZoomIn size={15} /></ActionIcon></Tooltip>
      <Tooltip label="Zoom out"><ActionIcon size="sm" variant="subtle" aria-label="Zoom out" onClick={() => view.current?.zoomBy(1 / 1.4)}><IconZoomOut size={15} /></ActionIcon></Tooltip>
      <Tooltip label="Everything in sight"><ActionIcon size="sm" variant="subtle" aria-label="Everything in sight" onClick={() => view.current?.reset()}><IconFocusCentered size={15} /></ActionIcon></Tooltip>
      <Popover position="bottom-end" width={260}>
        <Popover.Target>
          <Tooltip label="Forces"><ActionIcon size="sm" variant="subtle" aria-label="Forces"><IconAdjustments size={15} /></ActionIcon></Tooltip>
        </Popover.Target>
        <Popover.Dropdown>
          <Stack gap="xs">
            {FORCE_CONTROLS.map((control) => (
              <Stack key={control.key} gap={2}>
                <Text size="xs">{control.label}</Text>
                <Slider size="xs" min={control.min} max={control.max} step={control.step} value={forces[control.key]} aria-label={control.label}
                  onChangeEnd={(value) => onForces({ ...forces, [control.key]: value })} />
              </Stack>
            ))}
            <Button size="xs" variant="light" onClick={() => view.current?.relayout()}>Lay out again</Button>
            <Tooltip label="Puts back the kinds shown, colours, rings, names, tiers, lone dots and forces as they first were" multiline w={220}>
              <Button size="xs" variant="subtle" onClick={onDefaults}>Reset to defaults</Button>
            </Tooltip>
          </Stack>
        </Popover.Dropdown>
      </Popover>
    </Group>
  );
}

function NodeList({ nodes, style, height, selected, picked, onSelect, onOpen }: {
  nodes: GraphNode[]; style: GraphStyle; height: number | string; selected: string | null; picked?: ReadonlySet<string> | undefined;
  onSelect: (id: string) => void; onOpen: (id: string) => void;
}) {
  return (
    <div style={{ maxHeight: height, overflow: "auto" }}>
      <Table striped highlightOnHover stickyHeader aria-label="Shown">
        <Table.Thead><Table.Tr><Table.Th>Name</Table.Th><Table.Th>Kind</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {nodes.map((node) => (
            <Table.Tr key={node.id} aria-selected={node.id === selected} onClick={() => onSelect(node.id)} style={{ cursor: "pointer" }}>
              <Table.Td>
                <Text size="sm" ff="monospace" style={{ overflowWrap: "anywhere" }}>
                  {node.label}{picked?.has(node.id) && <Text span size="xs" fw={700} ff="text" ml={8} aria-label="Picked">✓ picked</Text>}
                </Text>
              </Table.Td>
              <Table.Td><Text size="sm">{style.what?.(node) ?? style.kinds[node.kind]!.name[0]}</Text></Table.Td>
              <Table.Td><Button size="compact-xs" variant="subtle" onClick={(event) => { event.stopPropagation(); onOpen(node.id); }}>Open</Button></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}
