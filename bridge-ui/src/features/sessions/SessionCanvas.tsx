/** The session canvas drawn (React Flow): the nodes and edges
 * `canvasLayout` placed. Each node can be dragged, but not out of the
 * frame or panel it is in (where it was moved to is kept per session in
 * this browser; **Reset layout** forgets it). Pointing at an edge, or at a
 * node, brings out its edges and the nodes they join (pointing at a hook's
 * frame, also what it reads from the steps). Its own chunk, loaded with
 * the session page. */

import "@xyflow/react/dist/style.css";

import { ActionIcon, Badge, Button, Group, Paper, Select, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { IconRestore, IconRoute } from "@tabler/icons-react";
import {
  Background,
  BaseEdge,
  ConnectionMode,
  Controls,
  type Connection,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getSmoothStepPath,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  useNodesState,
} from "@xyflow/react";
import { type CSSProperties,
  createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";

import type { Point } from "./routes";
import { styleNonce } from "../../ui/nonce";
import { type Across, type CanvasEdge, type CanvasNode, type EdgeKind, FOOT, FRAME_HEAD, type Side, type Track, TRACK_GAP, TRACK_START } from "./canvas";
import { type Category, describePin, type Pin, type PinState, type Wiring } from "./wiring";

type Data = { node: CanvasNode; onOpen: (node: CanvasNode) => void; editing?: boolean };

/** A role's filler, as its selector offers it: an instance of the session
 * (`instance:`), a catalog component to add (`component:`), or none. */
export interface FillerChoice {
  value: string;
  label: string;
  group: string;
}

/** What the nodes need to draw their pins and roles (edit mode, and roles read-only). */
export interface CanvasWiring {
  wiring: Wiring;
  editing: boolean;
  /** An input pin clicked: `consumer`'s pin `pin`. */
  onPin: (consumer: string, pin: Pin) => void;
  /** The fillers a role's selector offers, for a category. */
  choices: (category: Category) => FillerChoice[];
  /** A filler chosen in a role's selector (a `FillerChoice.value`). */
  onChoose: (role: string, value: string) => void;
}

const WiringContext = createContext<CanvasWiring | null>(null);

/** Where a node's pins are: its inputs (the dependencies it declares) on its left, its output on its right. */
export const OUT = "out";
export const pinHandle = (pin: string) => `in-${pin}`;

const PIN_COLOURS: Record<PinState, string> = {
  wired: "var(--mantine-color-blue-6)",
  role: "var(--mantine-color-cyan-6)",
  auto: "var(--mantine-color-gray-6)",
  unfilled: "var(--mantine-color-red-6)",
};

/** A role's own colour (its border, its wires). */
const ROLE_COLOUR = "var(--mantine-color-cyan-6)";

const PIN_SIZE = 10;

/** The input pins along a node's top edge and its output pin at its bottom
 * (edit mode): filled when wired, hollow when filled as the session says
 * (grey: by a component of its name; cyan: by a role) or by nothing (red). */
function Pins({ node }: { node: CanvasNode }) {
  const context = useContext(WiringContext);
  if (!context?.editing || node.kind === "role") return null;
  const pins = context.wiring.pins.get(node.id) ?? [];
  const output = context.wiring.categories.has(node.id);
  return (
    <>
      {pins.map((pin, at) => (
        <Handle key={pin.name} id={pinHandle(pin.name)} type="target" position={Position.Top}
          title={`${pin.name} (${pin.category}${pin.local ? ", local" : ""}): ${describePin(pin)}`}
          aria-label={`Pin ${node.id}.${pin.name}`}
          onClick={(event) => {
            event.stopPropagation();
            context.onPin(node.id, pin);
          }}
          style={{
            left: `${(100 * (at + 1)) / (pins.length + 1)}%`, width: PIN_SIZE, height: PIN_SIZE, cursor: "pointer",
            background: pin.state === "wired" ? PIN_COLOURS.wired : "var(--mantine-color-body)",
            border: `2px ${pin.local ? "dotted" : "solid"} ${PIN_COLOURS[pin.state]}`,
          }} />
      ))}
      {output && (
        <Handle id={OUT} type="source" position={Position.Bottom} title={`${node.id}: drag onto a pin it fits`}
          aria-label={`Output ${node.id}`}
          style={{ width: PIN_SIZE, height: PIN_SIZE, background: "var(--mantine-color-blue-6)", border: "2px solid var(--mantine-color-body)" }} />
      )}
    </>
  );
}

/** A role's title and its selector (a read-only line out of edit mode). */
function RoleSelector({ role, category, filler }: { role: string; category: Category; filler: string | null }) {
  const context = useContext(WiringContext);
  if (!context) return null;
  const object = context.wiring.roles.find((item) => item.name === role);
  const current = filler ? `instance:${filler}` : null;
  return (
    <Stack gap={2} className="nodrag" onClick={(event) => event.stopPropagation()}>
      <Text size="xs" fw={700} c="cyan" style={{ whiteSpace: "nowrap" }}>
        role · {role}{object && !object.used ? " · not used" : ""}{object && !object.bound && filler ? " · by name" : ""}
      </Text>
      {context.editing ? (
        <Select size="xs" aria-label={`Fill the role ${role}`} placeholder="choose what fills it" value={current}
          data={groupedChoices(context.choices(category), current, filler)} searchable comboboxProps={{ withinPortal: true }}
          onChange={(value) => value && value !== current && context.onChoose(role, value)} />
      ) : (
        <Text size="xs" c={filler ? undefined : "red"}>{filler ?? "nothing fills it"}</Text>
      )}
    </Stack>
  );
}

function groupedChoices(choices: FillerChoice[], current: string | null, filler: string | null) {
  const all = current && !choices.some((choice) => choice.value === current)
    ? [{ value: current, label: filler!, group: "In the session" }, ...choices] : choices;
  const groups = [...new Set(all.map((choice) => choice.group))];
  return [...groups.map((group) => ({ group, items: all.filter((choice) => choice.group === group).map(({ value, label }) => ({ value, label })) })),
    { group: "", items: [{ value: "none", label: "None (unbind)" }] }];
}

const SIDES: Record<Side, Position> = { top: Position.Top, bottom: Position.Bottom, left: Position.Left, right: Position.Right };

const FILL: Partial<Record<CanvasNode["kind"], string>> = {
  step: "var(--mantine-color-blue-light)",
  hook: "var(--mantine-color-grape-light)",
  "session-hook": "var(--mantine-color-grape-light)",
  resource: "var(--mantine-color-teal-light)",
  settings: "var(--mantine-color-gray-light)",
};

const PANEL_TINT: Record<string, string> = {
  shared: "var(--mantine-color-violet-light)",
  own: "var(--mantine-color-blue-light)",
  defaults: "var(--mantine-color-gray-light)",
};

const EDGE_COLOURS: Record<EdgeKind, string> = {
  order: "var(--mantine-color-gray-5)",
  reads: "var(--mantine-color-cyan-5)",
  requires: "var(--mantine-color-orange-5)",
  wraps: "var(--mantine-color-grape-4)",
  companion: "var(--mantine-color-teal-4)",
};

const DASHES: Partial<Record<EdgeKind, string>> = { reads: "6 4", wraps: "2 4" };

const LEGEND: [EdgeKind, string][] = [
  ["order", "runs next (with the keys it passes on)"],
  ["reads", "reads a key from"],
  ["requires", "needs"],
  ["wraps", "wraps"],
];

/** A handle on every side, to and from (an edge picks its sides): never
 * connected by hand (edit mode wires pins). */
function Handles() {
  return (
    <>
      {Object.entries(SIDES).map(([side, position]) => (
        <span key={side}>
          <Handle id={`t-${side}`} type="target" position={position} isConnectable={false} style={{ opacity: 0 }} />
          <Handle id={`s-${side}`} type="source" position={position} isConnectable={false} style={{ opacity: 0 }} />
        </span>
      ))}
    </>
  );
}

function Chips({ node }: { node: CanvasNode }) {
  return (
    <Group gap={4} wrap="nowrap">
      {node.group === "shared" && (
        <Badge size="xs" variant="light" color="violet">
          shared{node.sharedWith ? ` · ${node.sharedWith}` : ""}
        </Badge>
      )}
      {node.group === "own" && node.kind !== "resource" && (
        <Badge size="xs" variant="light" color="blue">
          this session
        </Badge>
      )}
      {node.group === "defaults" && node.kind !== "resource" && (
        <Badge size="xs" variant="light" color="gray">
          default
        </Badge>
      )}
      {node.draft && (
        <Badge size="xs" variant="outline" color="red" title="Added by the edit; drawn in its place once the edit plans">
          not placed
        </Badge>
      )}
      {node.problems && (
        <Badge size="xs" variant="filled" color="red" title={node.problems.join("\n")}>
          needs fixing
        </Badge>
      )}
      {node.changed > 0 && (
        <Badge size="xs" variant="filled" color="orange">
          {node.changed} changed
        </Badge>
      )}
      {node.keysUnknown && (
        <Badge size="xs" variant="outline" color="gray" title={node.keysUnknown}>
          keys unknown
        </Badge>
      )}
    </Group>
  );
}

function Box({ data }: NodeProps<Node<Data>>) {
  const { node, onOpen } = data;
  const unfilledRole = node.kind === "role";
  const filler = unfilledRole ? null : node.id;
  return (
    <>
      <Handles />
      <Pins node={node} />
      <Stack
        gap={4}
        w={node.width}
        h={node.height}
        px="xs"
        py={6}
        style={{
          background: unfilledRole ? undefined : FILL[node.kind],
          border: node.problems ? `2px ${node.draft ? "dashed" : "solid"} var(--mantine-color-red-6)`
            : node.role ? `3px double ${unfilledRole ? "var(--mantine-color-red-6)" : ROLE_COLOUR}`
              : `1px solid var(--mantine-color-default-border)`,
          borderRadius: "var(--mantine-radius-sm)",
        }}
      >
        {!unfilledRole && (
          <UnstyledButton
            aria-label={`Open ${node.label}`}
            title={node.component && node.component !== node.label ? `${node.label} (${node.component})` : node.label}
            onClick={() => onOpen(node)}
          >
            <Stack gap={2}>
              <Text size="sm" fw={600} style={{ overflowWrap: "anywhere" }}>
                {node.label}
              </Text>
              {node.component && node.component !== node.label && (
                <Text size="xs" c="dimmed" ff="monospace" style={{ overflowWrap: "anywhere" }}>
                  {node.component}
                </Text>
              )}
              <Chips node={node} />
            </Stack>
          </UnstyledButton>
        )}
        {node.role && <RoleSelector role={node.role} category={(unfilledRole ? node.component : categoryOfNode(node)) as Category} filler={filler} />}
      </Stack>
    </>
  );
}

/** A drawn component's category, from its kind on the canvas. */
function categoryOfNode(node: CanvasNode): Category {
  return node.kind === "step" ? "step" : node.kind === "hook" || node.kind === "session-hook" ? "hook" : "resource";
}

/** A hook around the steps: its name where its callback runs before them,
 * "after" where it runs after them. */
function Frame({ data }: NodeProps<Node<Data>>) {
  const { node, onOpen } = data;
  return (
    <div
      style={{
        width: node.width,
        height: node.height,
        border: node.problems ? "2px solid var(--mantine-color-red-6)"
          : node.role ? `4px double ${ROLE_COLOUR}` : "2px solid var(--mantine-color-grape-5)",
        borderRadius: "var(--mantine-radius-md)",
        position: "relative",
      }}
    >
      <Handles />
      <Pins node={node} />
      <Group gap={6} px={8} h={FRAME_HEAD} wrap="nowrap" align="center">
        <UnstyledButton aria-label={`Open ${node.label}`} onClick={() => onOpen(node)}>
          <Text size="xs" fw={700} c="grape" style={{ whiteSpace: "nowrap" }}>
            {node.label} · before
          </Text>
        </UnstyledButton>
        <Chips node={node} />
        {node.role && <FrameRole role={node.role} filler={node.id} />}
      </Group>
      <Text size="xs" c="grape" fw={600} px={8} style={{ position: "absolute", bottom: 0, height: FOOT, lineHeight: `${FOOT}px` }}>
        {node.label} · after
      </Text>
    </div>
  );
}

/** A hook role's selector in its frame's title, on one line. */
function FrameRole({ role, filler }: { role: string; filler: string }) {
  const context = useContext(WiringContext);
  if (!context) return null;
  return (
    <Group gap={4} wrap="nowrap" className="nodrag" onClick={(event) => event.stopPropagation()}>
      <Text size="xs" fw={700} c="cyan" style={{ whiteSpace: "nowrap" }}>role · {role}</Text>
      {context.editing && (
        <Select size="xs" w={170} aria-label={`Fill the role ${role}`} value={`instance:${filler}`}
          data={groupedChoices(context.choices("hook"), `instance:${filler}`, filler)} searchable comboboxProps={{ withinPortal: true }}
          onChange={(value) => value && value !== `instance:${filler}` && context.onChoose(role, value)} />
      )}
    </Group>
  );
}

/** A tier's band, or a group's panel: a titled area its members are in. */
function Area({ data }: NodeProps<Node<Data>>) {
  const { node } = data;
  const tier = node.kind === "tier";
  return (
    <div
      role="group"
      aria-label={node.label}
      style={{
        width: node.width,
        height: node.height,
        background: tier ? undefined : PANEL_TINT[node.group ?? "defaults"],
        border: tier ? "1px dashed var(--mantine-color-gray-6)" : "1px solid var(--mantine-color-default-border)",
        borderRadius: "var(--mantine-radius-md)",
      }}
    >
      <Text size="xs" fw={700} c="dimmed" tt="uppercase" px={10} py={6}>
        {node.label}
      </Text>
    </div>
  );
}

const NODE_TYPES = { box: Box, frame: Frame, area: Area };

function typeOf(node: CanvasNode): keyof typeof NODE_TYPES {
  if (node.kind === "tier" || node.kind === "panel") return "area";
  if (node.kind === "hook" && !node.parent?.startsWith("panel-")) return "frame";
  return "box";
}

type Style = { colour: string; faded: boolean; lit?: boolean; labelColour?: string };

/** An edge's line; pointed at (`lit`), a halo in its own colour behind it:
 * a wider, translucent stroke, not an SVG filter (whose region the GPU
 * draws coarse and stretched, as blurred rectangles across the canvas). */
function Line({ id, path, markerEnd, style, data, interactionWidth = 10 }: {
  id: string;
  path: string;
  markerEnd?: string;
  style?: CSSProperties;
  data: Style;
  interactionWidth?: number;
}) {
  return (
    <>
      {data.lit && (
        <path d={path} fill="none" stroke={data.colour} strokeWidth={Number(style?.strokeWidth ?? 2) + 6}
          strokeOpacity={0.35} strokeLinecap="round" strokeLinejoin="round" style={{ pointerEvents: "none" }} />
      )}
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} interactionWidth={interactionWidth} />
    </>
  );
}
type TrackData = Style & { track: Track };
type AcrossData = Style & { across: Across };

/** An edge's label, drawn above the canvas at (x, y), from its left. */
function Label({ x, y, text, colour, faded, centred = false }: Style & { x: number; y: number; text: unknown; centred?: boolean }) {
  return (
    <EdgeLabelRenderer>
      <div
        className="nodrag nopan"
        style={{
          position: "absolute",
          transform: `translate(${x}px, ${y}px) translate(${centred ? "-50%" : "0"}, -50%)`,
          background: "var(--mantine-color-body)",
          color: colour,
          fontSize: 11,
          fontWeight: 600,
          padding: "1px 4px",
          borderRadius: 3,
          whiteSpace: "nowrap",
          opacity: faded ? 0.25 : 1,
          pointerEvents: "none",
        }}
      >
        {text as string}
      </div>
    </EdgeLabelRenderer>
  );
}

/** A read between steps not next to each other: out of its source's right
 * side, down (or up) its track, into its target's right side; its label on
 * the track. */
function TrackEdge({ id, sourceX, sourceY, targetX, targetY, data, label, markerEnd, style }: EdgeProps<Edge<TrackData>>) {
  const { track, colour, faded } = data!;
  const start = sourceY + track.sourceOffset;
  const end = targetY + track.targetOffset;
  const x = Math.max(sourceX, targetX) + TRACK_START + track.track * TRACK_GAP;
  const labelY = start + (end - start) * track.labelAt;
  return (
    <>
      <Line id={id} path={`M ${sourceX} ${start} H ${x} V ${end} H ${targetX}`} markerEnd={markerEnd} style={style} data={data!} interactionWidth={12} />
      <Label x={x - 4} y={labelY} text={label} colour={colour} faded={faded} />
    </>
  );
}

/** A read between a step and a hook around it, level with the step: from
 * the step's right side to the frame's, or back; its label by the step. */
function AcrossEdge({ id, sourceX, sourceY, targetX, targetY, data, label, markerEnd, style }: EdgeProps<Edge<AcrossData>>) {
  const { across, colour, faded } = data!;
  const y = (across.at === "source" ? sourceY : targetY) + across.offset;
  const step = across.at === "source" ? sourceX : targetX;
  return (
    <>
      <Line id={id} path={`M ${sourceX} ${y} H ${targetX}`} markerEnd={markerEnd} style={style} data={data!} />
      <Label x={step + 6} y={y - 9} text={label} colour={colour} faded={faded} />
    </>
  );
}

type RouteData = Style & { points: Point[] };

/** A path through its points, its corners rounded. */
function rounded(points: Point[], radius = 6): string {
  const kept = points.filter((point, at) => at === 0 || Math.hypot(point.x - points[at - 1]!.x, point.y - points[at - 1]!.y) > 0.5);
  let path = `M ${kept[0]!.x} ${kept[0]!.y}`;
  for (let at = 1; at < kept.length - 1; at += 1) {
    const [before, corner, after] = [kept[at - 1]!, kept[at]!, kept[at + 1]!];
    const [first, second] = [Math.hypot(corner.x - before.x, corner.y - before.y), Math.hypot(after.x - corner.x, after.y - corner.y)];
    const r = Math.min(radius, first / 2, second / 2);
    const into = { x: corner.x - ((corner.x - before.x) / first) * r, y: corner.y - ((corner.y - before.y) / first) * r };
    const out = { x: corner.x + ((after.x - corner.x) / second) * r, y: corner.y + ((after.y - corner.y) / second) * r };
    path += ` L ${into.x} ${into.y} Q ${corner.x} ${corner.y} ${out.x} ${out.y}`;
  }
  const last = kept.at(-1)!;
  return `${path} L ${last.x} ${last.y}`;
}

/** An edge on a route of its own (`routes`); its label over its longest run across. */
function RouteEdge({ id, data, label, markerEnd, style }: EdgeProps<Edge<RouteData>>) {
  const { points, colour, faded } = data!;
  const across = points.slice(1).map((point, at) => [points[at]!, point] as const).filter(([a, b]) => Math.abs(a.y - b.y) < 0.5);
  const longest = across.sort(([a, b], [c, d]) => Math.abs(d.x - c.x) - Math.abs(b.x - a.x))[0];
  return (
    <>
      <Line id={id} path={rounded(points)} markerEnd={markerEnd} style={style} data={data!} />
      {label && longest && (
        <Label x={Math.min(longest[0].x, longest[1].x) + 6} y={longest[0].y - 9} text={label} colour={colour} faded={faded} />
      )}
    </>
  );
}

/** An edge with no route of its own: React Flow's smooth step path. */
function StepEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, label, markerEnd, style }: EdgeProps<Edge<Style>>) {
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <>
      <Line id={id} path={path} markerEnd={markerEnd} style={style} data={data!} />
      {label && <Label x={labelX} y={labelY} text={label} colour={data!.labelColour ?? data!.colour} faded={data!.faded} centred />}
    </>
  );
}

const EDGE_TYPES = { track: TrackEdge, across: AcrossEdge, route: RouteEdge, step: StepEdge };

/** What is pointed at: an edge, or a node and its edges. */
type Focus = { edge: string } | { node: string } | null;

function edgeOf(edge: CanvasEdge, lit: boolean, faded: boolean, follow: (point: Point) => Point): Edge {
  const colour = EDGE_COLOURS[edge.kind];
  const width = edge.kind === "order" ? 2.5 : 2;
  const route = edge.route ? { points: edge.route.map(follow), colour, faded, lit } : undefined;
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: `s-${edge.from}`,
    targetHandle: `t-${edge.to}`,
    type: edge.track ? "track" : edge.across ? "across" : route ? "route" : "step",
    data: edge.track ? { track: edge.track, colour, faded, lit } : edge.across ? { across: edge.across, colour, faded, lit } : route ?? { colour, faded, lit, labelColour: edge.kind === "order" ? EDGE_COLOURS.reads : colour },
    zIndex: lit ? 2000 : 1000,
    label: edge.label,
    labelShowBg: true,
    labelBgPadding: [4, 2],
    labelBgStyle: { fill: "var(--mantine-color-body)", opacity: faded ? 0.25 : 1 },
    // The keys on a run-order arrow are reads, as the reads' colour says.
    labelStyle: { fill: edge.kind === "order" ? EDGE_COLOURS.reads : colour, fontSize: 11, fontWeight: 600, opacity: faded ? 0.25 : 1 },
    markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 18, height: 18 },
    style: {
      stroke: colour,
      strokeWidth: width,
      strokeDasharray: DASHES[edge.kind],
      opacity: faded ? 0.2 : 1,
    },
  };
}

/** The wires into every pin: from what fills it (an unfilled role's node
 * for a role nothing fills), solid when wired here, dashed when filled as
 * the session says. */
function wiresOf(wiring: Wiring, drawn: Set<string>): Edge[] {
  return [...wiring.pins].flatMap(([consumer, pins]) => pins.flatMap((pin): Edge[] => {
    const source = pin.filler ?? (pin.role ? `role:${pin.role}` : null);
    if (!source || !drawn.has(source) || !drawn.has(consumer)) return [];
    const colour = PIN_COLOURS[pin.state];
    return [{
      id: `wire-${consumer}-${pin.name}`, source, target: consumer, sourceHandle: OUT, targetHandle: pinHandle(pin.name),
      type: "default", zIndex: 1500, deletable: false,
      style: { stroke: colour, strokeWidth: 2, strokeDasharray: pin.state === "wired" ? undefined : "5 4" },
      markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 14, height: 14 },
    }];
  }));
}

type Moved = Record<string, { x: number; y: number }>;

const storageKey = (session: string) => `naavik.canvas.v1:${session}`;

function readMoved(session: string): Moved {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey(session)) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Moved) : {};
  } catch {
    return {};
  }
}

/** The nodes React Flow draws: positions relative to their parent, or
 * where they were moved to; never dragged out of their parent. */
function drawn(nodes: CanvasNode[], moved: Moved, onOpen: (node: CanvasNode) => void, editing = false): Node<Data>[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return nodes.map((node) => {
    const parent = node.parent ? byId.get(node.parent) : undefined;
    const area = node.kind === "tier" || node.kind === "panel" || typeOf(node) === "frame";
    return {
      id: node.id,
      type: typeOf(node),
      parentId: parent?.id,
      extent: parent ? "parent" : undefined,
      position: moved[node.id] ?? { x: node.x - (parent?.x ?? 0), y: node.y - (parent?.y ?? 0) },
      data: { node, onOpen, editing },
      width: node.width,
      height: node.height,
      // In edit mode a component written in the session is wired by drawing from it.
      connectable: editing,
      // Only a component the session writes is removed (Delete), never a default, the settings or an area.
      deletable: editing && node.entry !== undefined && node.group !== "defaults" && node.kind !== "settings" && !area,
      zIndex: area ? 0 : 10,
    };
  });
}

const LIT: CSSProperties = { outline: "3px solid var(--mantine-color-yellow-5)", outlineOffset: 2, borderRadius: "var(--mantine-radius-sm)" };

/** How far past the drawing the view may go, and what is dragged. */
const MARGIN = 400;

function extentOf(nodes: CanvasNode[]): [[number, number], [number, number]] {
  if (nodes.length === 0)
    return [
      [-MARGIN, -MARGIN],
      [MARGIN, MARGIN],
    ];
  const left = Math.min(...nodes.map((node) => node.x));
  const top = Math.min(...nodes.map((node) => node.y));
  const right = Math.max(...nodes.map((node) => node.x + node.width));
  const bottom = Math.max(...nodes.map((node) => node.y + node.height));
  return [
    [left - MARGIN, top - MARGIN],
    [right + MARGIN, bottom + MARGIN],
  ];
}

export default function SessionCanvas({
  session,
  nodes,
  edges,
  onOpen,
  bar,
  editing = false,
  wiring,
  onWire,
  onRemove,
}: {
  /** The session file: where its nodes were moved to is kept by it. */
  session: string;
  /** What the page puts in the canvas's bar, left of its own controls. */
  bar?: ReactNode;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  onOpen: (node: CanvasNode) => void;
  /** Edit mode: pins wired by dragging an output onto an input, components removed with Delete. */
  editing?: boolean;
  /** Each component's pins and the roles (drawn in edit mode; roles also read-only). */
  wiring?: CanvasWiring;
  /** `filler`'s output dropped on `consumer`'s pin `pin` (only where it fits). */
  onWire?: (filler: string, consumer: string, pin: string) => void;
  /** Nodes deleted (Delete or Backspace) in edit mode. */
  onRemove?: (ids: string[]) => void;
}) {
  const [needs, setNeeds] = useState(false);
  const [legend, setLegend] = useState(false);
  const [focus, setFocus] = useState<Focus>(null);
  const [moved, setMoved] = useState<Moved>(() => readMoved(session));
  const [shown, setShown, onNodesChange] = useNodesState(drawn(nodes, moved, onOpen, editing));
  useEffect(() => setShown(drawn(nodes, moved, onOpen, editing)), [nodes, moved, onOpen, editing, setShown]);
  const onNodeDragStop = useCallback(
    (_event: unknown, node: Node<Data>, dragged: Node<Data>[]) => {
      const next = { ...moved };
      for (const each of dragged.length ? dragged : [node]) next[each.id] = each.position;
      localStorage.setItem(storageKey(session), JSON.stringify(next));
      setMoved(next);
    },
    [moved, session],
  );
  const [flow, setFlow] = useState<ReactFlowInstance<Node<Data>> | null>(null);
  const reset = () => {
    localStorage.removeItem(storageKey(session));
    setMoved({});
    // Back where the layout put them, all in view.
    requestAnimationFrame(() => void flow?.fitView());
  };
  const pointed = focus && "node" in focus ? focus.node : null;
  const visible = useMemo(
    () =>
      edges.filter(
        // In edit mode the wires say what each component needs.
        (edge) => !(editing && (edge.kind === "requires" || edge.kind === "companion")) && (
          // What a node pointed at needs shows too, with the switch off.
          edge.source === pointed || edge.target === pointed ||
          ((needs || !edge.onRequest) && !edge.whenPointed)),
      ),
    [edges, needs, pointed, editing],
  );
  // What is pointed at: its edges, and the nodes at their ends.
  const lit = useMemo(() => {
    if (!focus) return null;
    const chosen = visible.filter((edge) => ("edge" in focus ? edge.id === focus.edge : edge.source === focus.node || edge.target === focus.node));
    const ends = new Set(chosen.flatMap((edge) => [edge.source, edge.target]));
    if ("node" in focus) ends.add(focus.node);
    return { edges: new Set(chosen.map((edge) => edge.id)), nodes: ends };
  }, [focus, visible]);
  // Where each node is now against where the layout put it: a route's points move with theirs.
  const follow = useMemo(() => {
    const laid = new Map(nodes.map((node) => [node.id, node]));
    const byId = new Map(shown.map((node) => [node.id, node]));
    const now = new Map<string, { x: number; y: number }>();
    const at = (id: string): { x: number; y: number } => {
      const known = now.get(id);
      if (known) return known;
      const node = byId.get(id)!;
      const parent = node.parentId ? at(node.parentId) : { x: 0, y: 0 };
      const found = { x: parent.x + node.position.x, y: parent.y + node.position.y };
      now.set(id, found);
      return found;
    };
    return (point: Point): Point => {
      const anchor = point.anchor ? laid.get(point.anchor) : undefined;
      if (!anchor || !byId.has(anchor.id)) return point;
      const here = at(anchor.id);
      return { x: point.x + here.x - anchor.x, y: point.y + here.y - anchor.y };
    };
  }, [nodes, shown]);
  const drawnIds = useMemo(() => new Set(nodes.map((node) => node.id)), [nodes]);
  const lines = useMemo(
    () => [
      ...visible.map((edge) => edgeOf(edge, lit?.edges.has(edge.id) ?? false, lit !== null && !lit.edges.has(edge.id), follow)),
      ...(editing && wiring ? wiresOf(wiring.wiring, drawnIds) : []),
    ],
    [visible, lit, follow, editing, wiring, drawnIds],
  );
  // A drop only where it fits: an output onto an input pin of its category, of another component.
  const ends = (connection: Connection | Edge) => {
    const outFirst = connection.sourceHandle === OUT;
    const [filler, consumer, handle] = outFirst
      ? [connection.source, connection.target, connection.targetHandle]
      : [connection.target, connection.source, connection.sourceHandle];
    const pin = handle?.startsWith("in-") ? handle.slice(3) : null;
    return { filler, consumer, pin };
  };
  const isValidConnection = (connection: Connection | Edge) => {
    if (!wiring) return false;
    const { filler, consumer, pin } = ends(connection);
    const wanted = pin ? wiring.wiring.pins.get(consumer)?.find((item) => item.name === pin) : undefined;
    return Boolean(wanted) && filler !== consumer && wiring.wiring.categories.get(filler) === wanted!.category;
  };
  const marked = useMemo(
    () => (lit ? shown.map((node) => (lit.nodes.has(node.id) && node.type === "box" ? { ...node, style: LIT } : node)) : shown),
    [shown, lit],
  );
  // The drawing and a margin around it: the view, and what is dragged, stay in it.
  const bounds = useMemo(() => extentOf(nodes), [nodes]);
  return (
    <Stack gap={4} h="100%">
      <Group gap="md"
        wrap="nowrap"
        justify="space-between"
        aria-label="Session bar"
      >
        <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
          {bar}
        </Group>
        <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
          <Tooltip label={needs ? "Hide what each step needs" : "Show what each step needs"}>
            <ActionIcon size="sm" variant={needs ? "filled" : "subtle"} aria-label="Show what each step needs" aria-pressed={needs}
              onClick={() => setNeeds((shown) => !shown)}>
              <IconRoute size={16} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Reset layout">
            <ActionIcon size="sm" variant="subtle" aria-label="Reset layout" onClick={reset} disabled={Object.keys(moved).length === 0}>
              <IconRestore size={16} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>
      <div
        style={{ flex: 1, minHeight: 420 }}
        aria-label="Session canvas"
        role="figure"
        data-editing={editing || undefined}
      >
        <WiringContext.Provider value={wiring ?? null}>
        {/* While editing, edges (drawn over the nodes, and more of them at the one pointed at) let the
            pointer through to the handles under them; the style takes the page's nonce, as the bridge's policy asks. */}
        {editing && <style nonce={styleNonce()}>{"[data-editing] .react-flow__edge, [data-editing] .react-flow__edge *, [data-editing] .react-flow__edgelabel-renderer * { pointer-events: none !important; }"}</style>}
        <ReactFlow
          nodes={marked}
          edges={lines}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onEdgeMouseEnter={(_event, edge) => setFocus({ edge: edge.id })}
          onEdgeMouseLeave={() => setFocus(null)}
          onNodeMouseEnter={(_event, node) => node.type !== "area" && setFocus({ node: node.id })}
          onNodeMouseLeave={() => setFocus(null)}
          onInit={setFlow}
          nodesConnectable={editing}
          // Any handle of the target ends a connection (its side's source handle is drawn over its target one).
          connectionMode={ConnectionMode.Loose}
          isValidConnection={isValidConnection}
          connectOnClick={false}
          onConnect={(connection) => {
            if (!isValidConnection(connection)) return;
            const { filler, consumer, pin } = ends(connection);
            onWire?.(filler, consumer, pin!);
          }}
          deleteKeyCode={editing ? ["Delete", "Backspace"] : null}
          onNodesDelete={(deleted) => onRemove?.(deleted.map((node) => node.id))}
          fitView
          minZoom={0.2}
          translateExtent={bounds}
          nodeExtent={bounds}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} />
          <Controls showInteractive={false} />
          <Panel position="top-right">
            <Button
              size="compact-xs"
              variant="default"
              onClick={() => setLegend((open) => !open)}
              aria-expanded={legend}
            >
              {legend ? "Hide legend" : "Legend"}
            </Button>
            {legend && (
              <Paper withBorder p={6} w={250} mt={4} aria-label="Legend">
              <Stack gap={2}>
                {LEGEND.map(([kind, label]) => (
                  <Group key={kind} gap={6} wrap="nowrap">
                    <svg width={28} height={8} aria-hidden style={{ flex: "none" }}>
                      <line x1={0} y1={4} x2={28} y2={4} stroke={EDGE_COLOURS[kind]} strokeWidth={2.5} strokeDasharray={DASHES[kind]} />
                    </svg>
                    <Text size="xs">{label}</Text>
                  </Group>
                ))}
              </Stack>
            </Paper>
            )}
          </Panel>
        </ReactFlow>
        </WiringContext.Provider>
      </div>
    </Stack>
  );
}
