/** A graph drawn as moving dots and lines, with its controls: the search
 * (matches lit, the rest dimmed), the kinds shown, how dots are coloured
 * and a legend hiding colour groups, the rings round groups of dots, every
 * name or only the hovered one's, tiers, lone dots on or off, how far a
 * local graph reaches, the forces, zoom, the states lit (the rest dimmed),
 * and a List of the same dots. The choices are kept in this browser under
 * the graph's settings name (`settings.ts`); the search, the states lit and
 * the selection are not. Selecting a dot
 * opens the feature's side panel; double-clicking it opens it. A feature
 * gives the graph, its style, its settings name and its panel: nothing
 * else. */

import { ActionIcon, Alert, Button, Checkbox, Chip, Group, Menu, Paper, Popover, SegmentedControl, Select, Slider, Stack, Table, Text,
  TextInput, Tooltip } from "@mantine/core";
import { IconAdjustments, IconFocusCentered, IconSearch, IconZoomIn, IconZoomOut } from "@tabler/icons-react";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { Drawing } from "./Drawing";
import { Pills, StateFilter } from "./Pills";
import { drawnGraph, type Graph, type GraphNode, type GraphReading, type GraphStyle } from "./model";
import type { GraphDrawingView } from "./renderers/renderer";
import type { Forces } from "./scene";
import { DEPTHS, FORCE_CONTROLS, useGraphSettings } from "./settings";

/** The rings choice that draws none. */
const NO_RINGS = "none";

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
  height: number | string;
  /** What the side panel shows for the selected node; none: no side panel. */
  panel?: (node: GraphNode, actions: PanelActions) => ReactNode;
  /** Called when a dot (or a row of the list) is opened. */
  onOpen?: (node: GraphNode) => void;
  /** A local graph: only the dots up to a depth (1 at first, the reader may change it) from these. */
  around?: string[];
  /** The dot (or ring) of the page the reader is at, and the dots of those they have been at: marked. */
  here?: string | null;
  visited?: string[];
}

const NONE: string[] = [];

export function NetworkGraph({ graph, style, label, settingsName, height, panel, onOpen, around, here = null, visited = NONE }: NetworkGraphProps) {
  const [settings, changeSettings, resetSettings] = useGraphSettings(settingsName, style);
  const [search, setSearch] = useState("");
  const [states, setStates] = useState<string[]>(NONE);
  const [selected, setSelected] = useState<string | null>(null);
  const [aroundIds] = useState(around ?? null);
  const reading = useMemo<GraphReading>(() => {
    const { depth, ...kept } = settings;
    return { ...kept, search, states, selected, here, visited, around: aroundIds && { ids: aroundIds, depth } };
  }, [settings, search, states, selected, here, visited, aroundIds]);
  const [shownAs, setShownAs] = useState<"graph" | "list">("graph");
  /** The search and the selection are this visit's; every other choice is a setting, kept. */
  const change = (next: Partial<Omit<GraphReading, "states" | "here" | "visited">>) => {
    const { search: nextSearch, selected: nextSelected, around: nextAround, ...kept } = next;
    if (nextSearch !== undefined) setSearch(nextSearch);
    if ("selected" in next) setSelected(nextSelected ?? null);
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
  const open = (id: string) => { const node = byId.get(id); if (node) onOpen?.(node); };
  // A graph its style does not cover is a mistake in the control room, said where the graph would be.
  if (drawing.refused !== null) {
    return <Alert color="red" title="This graph cannot be drawn" role="alert">{drawing.refused}</Alert>;
  }
  const { drawn } = drawing;

  return (
    <Stack gap="xs" aria-label={label} role="group">
      <Group justify="space-between" gap="xs" wrap="wrap">
        <TextInput size="xs" w={220} placeholder="Search" aria-label="Search the graph" leftSection={<IconSearch size={14} />}
          value={reading.search} onChange={(event) => change({ search: event.currentTarget.value })} />
        <Group gap="xs">
          <KindsMenu kinds={drawn.kinds} onChange={(kinds) => change({ kinds })} />
          {Object.keys(style.colourings).length > 1 && (
            <Select size="xs" w={170} aria-label="Colour by" data={Object.keys(style.colourings).map((name) => ({ value: name, label: `Colour by ${name}` }))}
              value={reading.colouring} allowDeselect={false} onChange={(value) => value && change({ colouring: value, hiddenGroups: [] })} />
          )}
          {Object.keys(style.groupings ?? {}).length > 0 && (
            <Select size="xs" w={160} aria-label="Rings" allowDeselect={false} value={reading.grouping ?? NO_RINGS}
              data={[...Object.keys(style.groupings ?? {}).map((name) => ({ value: name, label: `Rings by ${name}` })),
                { value: NO_RINGS, label: "No rings" }]}
              onChange={(value) => value && change({ grouping: value === NO_RINGS ? null : value })} />
          )}
          {reading.around && (
            <SegmentedControl size="xs" aria-label="How far" value={String(reading.around.depth)}
              data={DEPTHS.map((depth) => ({ value: String(depth), label: `${depth} step${depth > 1 ? "s" : ""}` }))}
              onChange={(value) => change({ around: { ids: reading.around!.ids, depth: Number(value) } })} />
          )}
          {/* Pills, the label inside each: a switch's label beside it reads as the next one's in a row. */}
          <Chip size="xs" variant="light" checked={reading.allNames} onChange={(checked) => change({ allNames: checked })}>All names</Chip>
          {Object.values(style.kinds).some((kind) => kind.tier !== undefined) && (
            <Chip size="xs" variant="light" checked={reading.tiers} onChange={(checked) => change({ tiers: checked })}>Tiers</Chip>
          )}
          <Chip size="xs" variant="light" checked={reading.lone} onChange={(checked) => change({ lone: checked })}>Lone dots</Chip>
          {shownAs === "graph" && <ViewControls view={view} forces={reading.forces} onForces={(forces) => change({ forces })} onDefaults={resetSettings} />}
          <SegmentedControl size="xs" aria-label="Shown as" value={shownAs} onChange={(value) => setShownAs(value as "graph" | "list")}
            data={[{ value: "graph", label: "Graph" }, { value: "list", label: "List" }]} />
        </Group>
      </Group>
      <Group gap="md" wrap="wrap">
        {drawn.legend.length > 1 && (
          <Pills label="Colours" pills={drawn.legend.map((group) => ({ ...group, on: !group.hidden, faded: group.hidden,
            hint: group.hidden ? `Show ${group.name}` : `Hide ${group.name}` }))}
            onToggle={(name) => change({
              hiddenGroups: reading.hiddenGroups.includes(name) ? reading.hiddenGroups.filter((each) => each !== name) : [...reading.hiddenGroups, name],
            })} />
        )}
        <StateFilter states={drawn.states} onChange={setStates} />
      </Group>
      <Group align="stretch" gap="xs" wrap="nowrap">
        <div style={{ flex: 1, minWidth: 0 }}>
          {shownAs === "graph"
            ? <Drawing scene={drawn.scene} height={height} label={label} view={view} onSelect={(id) => change({ selected: id })} onOpen={open} />
            : <NodeList nodes={drawn.nodes} style={style} height={height} selected={reading.selected}
              onSelect={(id) => change({ selected: id })} onOpen={open} />}
        </div>
        {panel && selectedNode && (
          <Paper withBorder p="sm" w={320} style={{ flexShrink: 0, overflow: "auto", maxHeight: height }} aria-label="Selected">
            {panel(selectedNode, { close: () => change({ selected: null }), select: (id) => change({ selected: id }) })}
          </Paper>
        )}
      </Group>
      {drawn.nodes.length === 0 && <Text size="sm" c="dimmed">Nothing to show: every kind or group shown is empty or hidden.</Text>}
    </Stack>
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

function ViewControls({ view, forces, onForces, onDefaults }: {
  view: React.RefObject<GraphDrawingView | null>; forces: Forces; onForces: (forces: Forces) => void; onDefaults: () => void;
}) {
  return (
    <Group gap={2}>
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

function NodeList({ nodes, style, height, selected, onSelect, onOpen }: {
  nodes: GraphNode[]; style: GraphStyle; height: number | string; selected: string | null;
  onSelect: (id: string) => void; onOpen: (id: string) => void;
}) {
  return (
    <div style={{ maxHeight: height, overflow: "auto" }}>
      <Table striped highlightOnHover stickyHeader aria-label="Shown">
        <Table.Thead><Table.Tr><Table.Th>Name</Table.Th><Table.Th>Kind</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {nodes.map((node) => (
            <Table.Tr key={node.id} aria-selected={node.id === selected} onClick={() => onSelect(node.id)} style={{ cursor: "pointer" }}>
              <Table.Td><Text size="sm" ff="monospace" style={{ overflowWrap: "anywhere" }}>{node.label}</Text></Table.Td>
              <Table.Td><Text size="sm">{style.what?.(node) ?? style.kinds[node.kind]!.name[0]}</Text></Table.Td>
              <Table.Td><Button size="compact-xs" variant="subtle" onClick={(event) => { event.stopPropagation(); onOpen(node.id); }}>Open</Button></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}
