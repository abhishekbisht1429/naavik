/** The session canvas drawn (React Flow): the nodes and edges
 * `canvasLayout` placed. Each node can be dragged, but not out of the
 * frame or panel it is in (where it was moved to is kept per session in
 * this browser; **Reset layout** forgets it). Pointing at an edge, or at a
 * node, brings out its edges and the nodes they join (pointing at a hook's
 * frame, also what it reads from the steps). Its own chunk, loaded with
 * the session page. */

import "@xyflow/react/dist/style.css";
import "./SessionCanvas.css";

import { ActionIcon, Badge, Button, Group, List, Modal, Paper, Select, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { IconPlus, IconRestore } from "@tabler/icons-react";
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
  NodeResizeControl,
  type Node,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  useNodesState,
} from "@xyflow/react";
import { type CSSProperties,
  createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { keyTip, needsTip, outputTip, type PinTip, reachOf } from "./pinTips";
import { rerouteMoved, type RoutedWire } from "./orthogonal";
import type { Point } from "./routes";
import { styleNonce } from "../../ui/nonce";
import { type CanvasEdge, type CanvasNode, type EdgeKind, FOOT, FRAME_HEAD, FRAME_INNER_GAP, isFrame, MARKER, routingShapes,
  type RunMarker, type Side } from "./canvas";
import { type Category, type Pin, type PinState, type Wiring } from "./wiring";

type Data = {
  node: CanvasNode;
  /** A panel drawn tightened round what is in it: how far its origin moved for that. */
  shift?: { x: number; y: number };
  onOpen: (node: CanvasNode) => void;
  editing?: boolean;
  /** A frame or an area made larger: kept, as a drag is. */
  onResized?: (id: string, placed: Placed) => void;
};

/** A frame's or an area's control to make it larger (never smaller than
 * laid out, so what is inside it stays inside), kept when let go: a plus
 * at its bottom-right corner, shown while the pointer is over it. */
function Resizer({ data }: { data: Data }) {
  const { node, onResized } = data;
  return (
    <NodeResizeControl position="bottom-right" className="canvas-grow" minWidth={node.width} minHeight={node.height}
      onResizeEnd={(_event, size) => onResized?.(node.id, size)}>
      <IconPlus size={14} stroke={2.5} aria-label={`Resize ${node.label}`} />
    </NodeResizeControl>
  );
}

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

/** A pin's tip: shown promptly when pointed at or focused, never in the way of a drag. */
function Tip({ tip, children }: { tip: PinTip; children: React.ReactElement }) {
  return (
    <Tooltip openDelay={80} withinPortal multiline maw={300} events={{ hover: true, focus: true, touch: false }}
      label={
        <Stack gap={0}>
          <Text size="xs" fw={700}>{tip.title}</Text>
          {tip.lines.map((line, at) => <Text key={at} size="xs">{line}</Text>)}
        </Stack>
      }>
      {children}
    </Tooltip>
  );
}

/** How far past its mark a pin is pointed at (`.canvas-pin::before`). */
const reach = (pixels: number) => ({ "--pin-reach": `${pixels}px` }) as CSSProperties;

/** A node's key pins, where the layout put them: what it writes along its
 * bottom (a hook's under its before bar), what it reads along its top (a
 * hook's on its after bar), a pin per component at the other end; a key it
 * reads that nothing writes, red. Their keys on hover. */
function KeyPins({ node }: { node: CanvasNode }) {
  return (
    <>
      {(node.keyPins ?? []).map((pin, at, pins) => (
        <Tip key={at} tip={keyTip(pin)}>
        <div aria-label={`${pin.writes ? "Writes" : "Reads"} ${pin.keys.join(", ")}${pin.with ? ` ${pin.writes ? "to" : "from"} ${pin.with}` : ""}`}
          tabIndex={0} className="canvas-pin"
          style={{
            ...reach(reachOf(pins, at, KEY_PIN)),
            position: "absolute", left: pin.x, top: pin.y, width: KEY_PIN, height: KEY_PIN, transform: "translate(-50%, -50%)",
            background: pin.missing ? "var(--mantine-color-red-6)" : "var(--mantine-color-body)",
            border: `2px solid ${pin.missing ? "var(--mantine-color-red-6)" : pin.writes ? WRITE_PIN : EDGE_COLOURS.reads}`,
            borderRadius: 2, zIndex: 2,
          }} />
        </Tip>
      ))}
    </>
  );
}
const KEY_PIN = 8;

/** A node's "needs" pins, where the layout put them (a step's and a hook's
 * down its right side, a resource's along its top), and the output what it
 * provides is dragged from (a resource's at its bottom, a step's or a hook's
 * on its right): filled when wired, hollow when filled as the session says
 * (grey: by a component of its name; cyan: by a role) or by nothing (red). */
function Pins({ node }: { node: CanvasNode }) {
  const context = useContext(WiringContext);
  if (!context?.editing) return null;
  // A role nothing fills has no pins of its own; its wires start at its output.
  const pins = node.kind === "role" ? [] : context.wiring.pins.get(node.id) ?? [];
  const output = context.wiring.categories.has(node.id) || node.kind === "role";
  // In the iteration (a step, or a hook drawn as its frame): pins and output on the right.
  const inIteration = node.kind === "step" || (node.kind === "hook" && !node.parent?.startsWith("panel-"));
  // Where each pin is along its side (one laid out by percent: far from the others).
  const points = pins.map((pin, at) => {
    const point = node.pinPoints?.find((item) => item.name === pin.name);
    return point ? (point.side === "right" ? { x: 0, y: point.at } : { x: point.at, y: 0 }) : { x: 1e6 * (at + 1), y: 1e6 };
  });
  return (
    <>
      {pins.map((pin, at) => {
        const point = node.pinPoints?.find((item) => item.name === pin.name);
        const right = point?.side === "right";
        return (
        <Tip key={pin.name} tip={needsTip(pin)}>
        <Handle id={pinHandle(pin.name)} type="target" position={right ? Position.Right : Position.Top}
          aria-label={`Pin ${node.id}.${pin.name}`} tabIndex={0} className="canvas-pin"
          onClick={(event) => {
            event.stopPropagation();
            context.onPin(node.id, pin);
          }}
          style={{
            ...reach(reachOf(points, at, PIN_SIZE)),
            ...(right ? { top: point.at } : { left: point ? point.at : `${(100 * (at + 1)) / (pins.length + 1)}%` }),
            width: PIN_SIZE, height: PIN_SIZE, cursor: "pointer",
            background: pin.state === "wired" ? PIN_COLOURS.wired : "var(--mantine-color-body)",
            border: `2px ${pin.local ? "dotted" : "solid"} ${PIN_COLOURS[pin.state]}`,
          }} />
        </Tip>
        );
      })}
      {output && (
        <Tip tip={outputTip(node.kind === "role" ? node.label : node.id, context.wiring.categories.get(node.id), node.kind === "role")}>
        <Handle id={OUT} type="source" position={inIteration ? Position.Right : Position.Bottom} isConnectable={node.kind !== "role"}
          className={inIteration ? "canvas-output-tab canvas-pin" : "canvas-pin"} tabIndex={0}
          aria-label={`Output ${node.id}`}
          style={{ ...reach(4), width: inIteration ? 20 : PIN_SIZE, height: inIteration ? 20 : PIN_SIZE,
            background: inIteration ? "transparent" : "var(--mantine-color-blue-6)",
            border: inIteration ? "none" : "2px solid var(--mantine-color-body)",
            // A step's or a hook's, low on its right (a hook's in its title band), clear of its pins.
            ...(inIteration ? { top: node.kind === "hook" ? FRAME_HEAD - 6 : node.height - 6 } : {}) }} />
        </Tip>
      )}
    </>
  );
}

/** A role's title and its selector (a read-only line out of edit mode). */
function RoleSelector({ role, category, filler, onOpen }: {
  role: string; category: Category; filler: string | null;
  /** A role nothing fills: its title opens it (what it is, what may fill it). */
  onOpen?: () => void;
}) {
  const context = useContext(WiringContext);
  if (!context) return null;
  const object = context.wiring.roles.find((item) => item.name === role);
  const current = filler ? `instance:${filler}` : null;
  const title = (
    <Text size="xs" fw={700} c="cyan" style={{ whiteSpace: "nowrap" }}>
      role · {role}{object && !object.used ? " · not used" : ""}{object && !object.bound && filler ? " · by name" : ""}
    </Text>
  );
  return (
    <Stack gap={2} className="nodrag" onClick={(event) => event.stopPropagation()}>
      {onOpen ? <UnstyledButton aria-label={`Open role ${role}`} onClick={onOpen}>{title}</UnstyledButton> : title}
      {context.editing ? (
        <Select size="xs" aria-label={`Fill the role ${role}`} placeholder="choose what fills it" value={current}
          data={groupedChoices(context.choices(category), current, filler)} searchable comboboxProps={{ withinPortal: true }}
          onChange={(value) => value && value !== current && context.onChoose(role, value)} />
      ) : onOpen ? (
        <UnstyledButton onClick={onOpen} tabIndex={-1}><Text size="xs" c="red">nothing fills it</Text></UnstyledButton>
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
};

/** Run order's own colour: no other wire, pin or edge on the canvas uses it. */
const ORDER_COLOUR = "var(--mantine-color-pink-6)";
/** A write pin's border. */
const WRITE_PIN = "var(--mantine-color-gray-5)";

const EDGE_COLOURS: Record<EdgeKind, string> = {
  order: ORDER_COLOUR,
  reads: "var(--mantine-color-cyan-5)",
  requires: "var(--mantine-color-orange-5)",
  wraps: "var(--mantine-color-grape-4)",
  companion: "var(--mantine-color-teal-4)",
};

const DASHES: Partial<Record<EdgeKind, string>> = { reads: "6 4", wraps: "2 4", companion: "2 4" };

/** A line with no room to keep the routing rules (through a card, or a frame crossed again). */
const PINCHED_COLOUR = "var(--mantine-color-red-6)";

/** All needs lines share a colour; the pin shows how it is filled. */
const NEEDS_COLOUR = "var(--mantine-color-orange-5)";
const WIRE_LEGEND: [PinState, string][] = [
  ["wired", "wired here (this component's binding)"],
  ["role", "filled by a role"],
  ["auto", "filled automatically by the component of its name"],
  ["unfilled", "nothing fills it"],
];

const LEGEND: [EdgeKind, string][] = [
  ["order", "run order: a step to its number on the strip (not values passed on)"],
  ["reads", "passes keys on (write pin to read pin; hover or click: which)"],
  ["companion", "brings along (while one end is pointed at)"],
];

/** The run order strip's markers and the steps' order pins: which step is
 * pointed at (its wire, pin and marker lit), and pointing at or choosing one. */
const RunOrderContext = createContext<{ lit: string | null; point: (step: string | null) => void; choose: (step: string) => void } | null>(null);

const ordinal = (number: number) => `${number}${["th", "st", "nd", "rd"][number % 100 >= 11 && number % 100 <= 13 ? 0 : Math.min(number % 10, 4) % 4] ?? "th"}`;

/** The size of a step's order pin. */
const ORDER_PIN = 10;

/** A step's order pin, on its left: a dot where its wire to the strip leaves (the number is on the
 * strip's marker); none while its order is pending (no wire). */
function OrderPin({ node }: { node: CanvasNode }) {
  const context = useContext(RunOrderContext);
  if (node.runOrder === null || node.runOrder === undefined) return null;
  const lit = context?.lit === node.id;
  return (
    <div role="img" aria-label={`${node.id} runs ${ordinal(node.runOrder)}`}
      style={{
        position: "absolute", left: -ORDER_PIN / 2, top: node.height / 2, transform: "translateY(-50%)", zIndex: 3,
        width: ORDER_PIN, height: ORDER_PIN, borderRadius: "50%", background: ORDER_COLOUR,
        boxShadow: lit ? "0 0 0 3px var(--mantine-color-pink-2)" : undefined,
      }} />
  );
}

/** The run order strip: a line down with a marker per step, numbered in the
 * order they run (from the graph's step list; never reordered here), the
 * steps whose order is pending under a break, hollow and unnumbered. Dragged
 * as one; a marker pointed at lights its step and wire, chosen shows it. */
function RunOrder({ data }: NodeProps<Node<Data>>) {
  const { node } = data;
  const context = useContext(RunOrderContext);
  const markers = node.markers ?? [];
  const known = markers.filter((marker) => marker.number !== null);
  const pending = markers.filter((marker) => marker.number === null);
  const tip = (marker: RunMarker) => {
    if (marker.number === null) return `${marker.step}: order pending. ${marker.reason ?? ""}`.trim();
    const before = known[marker.number - 2]?.step;
    const after = known[marker.number]?.step;
    return `${marker.step} runs ${ordinal(marker.number)}${before ? `, after ${before}` : ""}${after ? `, before ${after}` : ""}`;
  };
  const dot = (marker: RunMarker) => {
    const lit = context?.lit === marker.step;
    return (
      <li key={marker.step} style={{ position: "absolute", top: marker.y, left: "50%", transform: "translate(-50%, -50%)", listStyle: "none" }}>
        <Tooltip label={tip(marker)} openDelay={80} withinPortal multiline maw={280} events={{ hover: true, focus: true, touch: false }}>
          <UnstyledButton aria-label={tip(marker)}
            onMouseEnter={() => context?.point(marker.step)} onMouseLeave={() => context?.point(null)}
            onFocus={() => context?.point(marker.step)} onBlur={() => context?.point(null)}
            onClick={(event) => {
              event.stopPropagation();
              context?.choose(marker.step);
            }}
            style={{
              width: MARKER, height: MARKER, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 11, fontWeight: 700,
              background: marker.number === null ? "var(--mantine-color-body)" : lit ? ORDER_COLOUR : "var(--mantine-color-body)",
              color: marker.number === null ? "var(--mantine-color-dimmed)" : lit ? "white" : ORDER_COLOUR,
              border: marker.number === null ? "2px dashed var(--mantine-color-gray-5)" : `2px solid ${ORDER_COLOUR}`,
              boxShadow: marker.problem ? "0 0 0 2px var(--mantine-color-red-6)" : lit ? `0 0 0 3px var(--mantine-color-pink-2)` : undefined,
            }}>
            {marker.number ?? ""}
          </UnstyledButton>
        </Tooltip>
      </li>
    );
  };
  const breakAt = pending[0] ? pending[0].y - MARKER : null;
  return (
    <div role="group" aria-label="Run order" style={{ position: "relative", width: node.width, height: node.height }}>
      <Handles />
      <Text aria-hidden c="dimmed" fw={600} style={{ position: "absolute", top: 0, left: "50%", transform: "translateX(-50%)",
        fontSize: 9, lineHeight: 1.15, textAlign: "center", textTransform: "uppercase", letterSpacing: 0.3 }}>
        Run<br />order
      </Text>
      {/* The line down, through the numbered ones. */}
      {known.length > 0 && (
        <div aria-hidden style={{ position: "absolute", left: "50%", top: known[0]!.y, height: known.at(-1)!.y - known[0]!.y,
          borderLeft: `2px solid ${ORDER_COLOUR}`, opacity: 0.5 }} />
      )}
      <ol aria-label="Steps in run order" style={{ margin: 0, padding: 0 }}>{known.map(dot)}</ol>
      {breakAt !== null && (
        <>
          <Text size="xs" c="dimmed" aria-hidden style={{ position: "absolute", top: breakAt - 8, left: "50%", transform: "translateX(-50%)",
            whiteSpace: "nowrap", borderTop: "1px dashed var(--mantine-color-gray-5)", lineHeight: 1.2, fontSize: 9 }}>
            Order pending
          </Text>
          <ul aria-label="Steps whose order is pending" style={{ margin: 0, padding: 0 }}>{pending.map(dot)}</ul>
        </>
      )}
    </div>
  );
}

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
      {node.group === "own" && node.entry !== undefined && node.kind !== "resource" && (
        <Badge size="xs" variant="light" color="blue">
          this session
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
      {(node.orderUnknown || node.keysUnknown) && (
        <Badge size="xs" variant="outline" color="gray" title={node.orderUnknown ?? node.keysUnknown ?? undefined}>
          {node.orderUnknown ? "order pending" : "keys unknown"}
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
      <KeyPins node={node} />
      {node.kind === "step" && node.runOrder !== undefined && <OrderPin node={node} />}
      <Stack
        gap={4}
        w={node.width}
        h={node.height}
        px="xs"
        py={6}
        style={{
          // A role nothing fills: its category's look (a resource's, a hook's, a step's).
          background: FILL[unfilledRole ? (node.component as CanvasNode["kind"]) : node.kind],
          border: node.problems ? "2px solid var(--mantine-color-red-6)"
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
        {node.role && <RoleSelector role={node.role} category={(unfilledRole ? node.component : categoryOfNode(node)) as Category} filler={filler}
          onOpen={unfilledRole ? () => onOpen(node) : undefined} />}
      </Stack>
    </>
  );
}

/** A drawn component's category, from its kind on the canvas. */
function categoryOfNode(node: CanvasNode): Category {
  return node.kind === "step" ? "step" : node.kind === "hook" || node.kind === "session-hook" ? "hook" : "resource";
}

/** A hook around the steps: a bar where its callback runs before them (its
 * name; what it needs, at the bar's left; what it writes, under the bar),
 * and a bar where it runs after them (what it reads, on the bar's top). */
function Frame({ data }: NodeProps<Node<Data>>) {
  const { node, onOpen } = data;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        border: node.problems ? "2px solid var(--mantine-color-red-6)"
          : node.role ? `4px double ${ROLE_COLOUR}` : "2px solid var(--mantine-color-grape-5)",
        borderRadius: "var(--mantine-radius-md)",
        position: "relative",
      }}
    >
      <Resizer data={data} />
      <Handles />
      <Pins node={node} />
      <KeyPins node={node} />
      <Group gap={6} px={8} h={FRAME_HEAD} wrap="nowrap" align="center" style={BAR}>
        <UnstyledButton aria-label={`Open ${node.label}`} onClick={() => onOpen(node)}>
          <Text size="xs" fw={700} c="grape" style={{ whiteSpace: "nowrap" }}>
            {node.label} · before
          </Text>
        </UnstyledButton>
        <Chips node={node} />
        {node.role && <FrameRole role={node.role} filler={node.id} />}
      </Group>
      <Text size="xs" c="dimmed" fw={600} px={8}
        style={{ ...BAR, borderBottom: undefined, borderTop: BAR.borderBottom, borderRadius: "0 0 var(--mantine-radius-md) var(--mantine-radius-md)",
          position: "absolute", bottom: 0, left: 0, right: 0,
          height: FOOT, lineHeight: `${FOOT}px` }}>
        {node.label} · after
      </Text>
    </div>
  );
}

/** A frame's before and after bars: tinted, an edge on the steps' side (where the key pins are). */
const BAR = { background: "var(--mantine-color-grape-light)", borderBottom: "1px solid var(--mantine-color-grape-4)",
  borderRadius: "var(--mantine-radius-md) var(--mantine-radius-md) 0 0" } as const;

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
        width: "100%",
        height: "100%",
        background: tier ? undefined : PANEL_TINT[node.group ?? "defaults"],
        border: tier ? "1px dashed var(--mantine-color-gray-6)" : "1px solid var(--mantine-color-default-border)",
        borderRadius: "var(--mantine-radius-md)",
      }}
    >
      {/* A panel is sized by what is in it; a tier's band is made larger by hand. */}
      {tier && <Resizer data={data} />}
      <Text size="xs" fw={700} c="dimmed" tt="uppercase" px={10} py={6}>
        {node.label}
      </Text>
    </div>
  );
}

const NODE_TYPES = { box: Box, frame: Frame, area: Area, strip: RunOrder };

function typeOf(node: CanvasNode): keyof typeof NODE_TYPES {
  if (node.kind === "run-order") return "strip";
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

type RouteData = Style & { points: Point[]; pinched?: boolean };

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

const EDGE_TYPES = { route: RouteEdge, step: StepEdge };

/** What is pointed at: an edge, or a node and its edges. */
type Focus = { edge: string } | { node: string } | null;

/** The keys a line passes on, as its label: a few, and how many more (a click lists them all). */
export function keysSummary(keys: string[]): string {
  return keys.length <= KEYS_SHOWN ? keys.join(", ") : `${keys.slice(0, KEYS_SHOWN).join(", ")} +${keys.length - KEYS_SHOWN} more (click)`;
}
const KEYS_SHOWN = 3;

/** An edge drawn; a "needs" edge runs from what is needed into its consumer's pin. */
function edgeOf(edge: CanvasEdge, lit: boolean, faded: boolean, placed: RoutedWire | undefined): Edge {
  const needs = edge.kind === "requires";
  const colour = needs ? NEEDS_COLOUR : EDGE_COLOURS[edge.kind];
  const order = edge.kind === "order";
  const width = order ? 2.5 : 2;
  // Routed from what needs; drawn from what is needed into the pin.
  const points = placed ? (needs ? [...placed.points].reverse() : placed.points) : undefined;
  const pinched = placed?.pinched ?? false;
  const route = points ? { points, colour: pinched ? PINCHED_COLOUR : colour, faded, lit, pinched } : undefined;
  const [source, target, from, to] = needs ? [edge.target, edge.source, edge.to, edge.from] : [edge.source, edge.target, edge.from, edge.to];
  return {
    id: edge.id,
    source,
    target,
    sourceHandle: `s-${from}`,
    targetHandle: `t-${to}`,
    type: route ? "route" : "step",
    data: route ?? { colour, faded, lit, labelColour: colour },
    zIndex: lit ? 2000 : 1000,
    // A key line's keys while pointed at (all of them, on a click, when many).
    label: edge.keys ? (lit ? keysSummary(edge.keys) : undefined) : edge.label,
    ...(edge.keys ? { className: "keys-line" } : {}),
    labelShowBg: true,
    labelBgPadding: [4, 2],
    labelBgStyle: { fill: "var(--mantine-color-body)", opacity: faded ? 0.25 : 1 },
    labelStyle: { fill: colour, fontSize: 11, fontWeight: 600, opacity: faded ? 0.25 : 1 },
    // A run order wire says which number a step is, not that anything flows: no arrowhead.
    ...(order ? {} : { markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 18, height: 18 } }),
    style: {
      stroke: colour,
      strokeWidth: width,
      ...(pinched ? { stroke: PINCHED_COLOUR } : {}),
      strokeDasharray: pinched || edge.uncertain ? "5 4" : needs ? undefined : DASHES[edge.kind],
      // Run order wires light, but the pointed-at step's.
      opacity: faded ? 0.2 : (edge.kind === "reads" || order) && !lit ? (order ? 0.4 : 0.6) : 1,
    },
  };
}

/** The wires into every pin: from what fills it (an unfilled role's node
 * for a role nothing fills), solid when wired here, dashed when filled as
 * the session says. */
/** Where a node was moved to (in its parent); a frame or area made larger, its size too. */
type Placed = { x: number; y: number; width?: number; height?: number };

/** How far above the frames round a consumer a dependency added for it goes. */
const ABOVE = 40;
/** How far from its parent's edges (below its title) a node is kept. */
const INSET = { side: 10, top: 30 };

/** Where in `parent` (sized `width` x `height`) what is in it may be: clear
 * of a frame's title and its `· after` line, or an area's title. */
function insideOf(parent: CanvasNode, width: number, height: number): [[number, number], [number, number]] {
  const frame = typeOf(parent) === "frame";
  return [
    [frame ? FRAME_INNER_GAP : 2, frame ? FRAME_HEAD + FRAME_INNER_GAP : INSET.top - 4],
    [width - (frame ? FRAME_INNER_GAP : 2), height - (frame ? FOOT + FRAME_INNER_GAP : 2)],
  ];
}

/** Where `added`, a dependency just added for `consumer`, is drawn (in its
 * parent, as `Placed`): above the outermost frame or area round the
 * consumer, lined up with it (the `index`th added for it right of those
 * before) -- as near there as its own parent, which it never leaves, lets it. */
function above(added: CanvasNode, consumer: CanvasNode, byId: Map<string, CanvasNode>, index: number, moved: Moved): Placed {
  let outer = consumer;
  while (outer.parent && byId.has(outer.parent)) outer = byId.get(outer.parent)!;
  const x = consumer.x + index * (added.width + 20);
  const y = outer.y - added.height - ABOVE;
  const parent = added.parent ? byId.get(added.parent) : undefined;
  if (!parent) return { x, y };
  const width = Math.max(parent.width, moved[parent.id]?.width ?? 0);
  const height = Math.max(parent.height, moved[parent.id]?.height ?? 0);
  const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
  // A parent dragged elsewhere is where it was dragged to.
  const origin = { x: parent.parent ? parent.x : moved[parent.id]?.x ?? parent.x, y: parent.parent ? parent.y : moved[parent.id]?.y ?? parent.y };
  return {
    x: within(x - origin.x, INSET.side, width - added.width - INSET.side),
    y: within(y - origin.y, INSET.top, height - added.height - INSET.side),
  };
}

/** The first free place in a component's parent, trying across a row before the next row. */
function freeSpot(added: CanvasNode, nodes: CanvasNode[], moved: Moved, preferred?: Placed): Placed {
  const parent = nodes.find((node) => node.id === added.parent);
  const siblings = nodes.filter((node) => node.parent === added.parent && node.id !== added.id).map((node) => ({
    x: moved[node.id]?.x ?? node.x - (parent?.x ?? 0),
    y: moved[node.id]?.y ?? node.y - (parent?.y ?? 0),
    width: Math.max(node.width, moved[node.id]?.width ?? 0),
    height: Math.max(node.height, moved[node.id]?.height ?? 0),
  }));
  const clear = (x: number, y: number) => siblings.every((other) =>
    x + added.width + 12 <= other.x || other.x + other.width + 12 <= x
    || y + added.height + 12 <= other.y || other.y + other.height + 12 <= y);
  if (preferred && clear(preferred.x, preferred.y)) return preferred;
  const left = parent ? INSET.side : 0;
  const top = parent ? (typeOf(parent) === "frame" ? FRAME_HEAD + FRAME_INNER_GAP : INSET.top) : 0;
  const right = parent ? Math.max(parent.width, moved[parent.id]?.width ?? 0) - INSET.side : Infinity;
  const rows = [top, ...siblings.map((item) => item.y + item.height + 16)].sort((a, b) => a - b);
  const columns = [left, ...siblings.map((item) => item.x + item.width + 16)].sort((a, b) => a - b);
  for (const y of rows) for (const x of columns) {
    if (x + added.width <= right && clear(x, y)) return { x, y };
  }
  return { x: Math.max(left, ...siblings.map((item) => item.x + item.width + 16)), y: top };
}
type Moved = Record<string, Placed>;

const storageKey = (session: string) => `naavik.canvas.v1:${session}`;

function readMoved(session: string): Moved {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey(session)) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Moved) : {};
  } catch {
    return {};
  }
}

/** Each panel's box drawn round what is in it, where that was moved to: its
 * laid-out margin on each side (room for its title and the routes along its
 * edge) round the boxes in it -- smaller than laid out when they were moved
 * closer, larger when moved apart. `shift`: how far its origin moves for
 * that, what is in it moving back as far, so nothing moves on the canvas. An
 * empty panel, or one as laid out, stays as laid out. */
export function fittedPanels(nodes: CanvasNode[], moved: Moved): Map<string, { shift: { x: number; y: number }; width: number; height: number }> {
  const fitted = new Map<string, { shift: { x: number; y: number }; width: number; height: number }>();
  for (const panel of nodes.filter((node) => node.kind === "panel")) {
    const inside = nodes.filter((node) => node.parent === panel.id);
    if (inside.length === 0) continue;
    const laid = inside.map((node) => ({ x: node.x - panel.x, y: node.y - panel.y, width: node.width, height: node.height }));
    const now = inside.map((node, at) => ({ ...laid[at]!, ...(moved[node.id] ? { x: moved[node.id]!.x, y: moved[node.id]!.y } : {}) }));
    const bounds = (boxes: typeof laid) => ({
      left: Math.min(...boxes.map((box) => box.x)), top: Math.min(...boxes.map((box) => box.y)),
      right: Math.max(...boxes.map((box) => box.x + box.width)), bottom: Math.max(...boxes.map((box) => box.y + box.height)),
    });
    const [was, is] = [bounds(laid), bounds(now)];
    const [left, top] = [is.left - was.left, is.top - was.top];
    fitted.set(panel.id, {
      shift: { x: left, y: top },
      width: is.right + (panel.width - was.right) - left,
      height: is.bottom + (panel.height - was.bottom) - top,
    });
  }
  return fitted;
}

/** The nodes React Flow draws: positions relative to their parent, or
 * where they were moved to; never dragged out of their parent; a panel
 * round what is in it (`fittedPanels`). */
function drawn(nodes: CanvasNode[], moved: Moved, onOpen: (node: CanvasNode) => void, editing = false,
  onResized?: (id: string, placed: Placed) => void): Node<Data>[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const panels = fittedPanels(nodes, moved);
  return nodes.map((node) => {
    const parent = node.parent ? byId.get(node.parent) : undefined;
    const area = node.kind === "tier" || node.kind === "panel" || typeOf(node) === "frame";
    const placed = moved[node.id];
    const fit = panels.get(node.id);
    // In a tightened panel: as far back as its origin moved.
    const back = parent ? panels.get(parent.id)?.shift ?? { x: 0, y: 0 } : { x: 0, y: 0 };
    const at = placed ? { x: placed.x, y: placed.y } : { x: node.x - (parent?.x ?? 0), y: node.y - (parent?.y ?? 0) };
    return {
      id: node.id,
      type: typeOf(node),
      parentId: parent?.id,
      // A component: never past its parent's left, top or titles. Dragged
      // (`onNodeDragStart`), what is dragged grows its parent as it goes; let
      // go, every frame or area round it holds it, every way (`withGrown`).
      extent: parent && !area
        ? [insideOf(parent, Math.max(parent.width, moved[parent.id]?.width ?? 0), Math.max(parent.height, moved[parent.id]?.height ?? 0))[0],
          [Infinity, Infinity]]
        : undefined,
      position: fit ? { x: at.x + fit.shift.x, y: at.y + fit.shift.y } : { x: at.x - back.x, y: at.y - back.y },
      data: { node, onOpen, editing, onResized, ...(fit ? { shift: fit.shift } : {}) },
      // A panel as large as what is in it; a frame or tier keeps the size it was made (never below its laid-out one).
      width: fit ? fit.width : Math.max(node.width, placed?.width ?? 0),
      height: fit ? fit.height : Math.max(node.height, placed?.height ?? 0),
      // In edit mode a component written in the session is wired by drawing from it.
      connectable: editing,
      // Only a component the session writes is removed (Delete), never a default, the settings or an area.
      deletable: editing && node.entry !== undefined && node.kind !== "settings" && !area,
      zIndex: area ? 0 : 10,
    };
  });
}

const LIT: CSSProperties = { outline: "3px solid var(--mantine-color-yellow-5)", outlineOffset: 2, borderRadius: "var(--mantine-radius-sm)" };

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
  addedFor = {},
  onLayoutAction,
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
  /** Dependencies just added, each for its consumer: drawn above it (once, as if moved there). */
  addedFor?: Record<string, string>;
  /** A user move, resize, or reset begins; the previous layout joins edit history. */
  onLayoutAction?: (before: string | null) => void;
}) {
  const [legend, setLegend] = useState(false);
  // The run order wires shown (hidden, the numbers on the steps and the strip stay).
  const [orderWires, setOrderWires] = useState(true);
  const [focus, setFocus] = useState<Focus>(null);
  // A key line clicked: every key it passes on.
  const [keysOf, setKeysOf] = useState<CanvasEdge | null>(null);
  const [moved, setMoved] = useState<Moved>(() => readMoved(session));
  const keep = useCallback((change: (items: Moved) => Moved) => setMoved((items) => {
    const next = change(items);
    localStorage.setItem(storageKey(session), JSON.stringify(next));
    return next;
  }), [session]);
  // A new component gets free space once; then its saved position takes over.
  const placedAbove = useRef(new Set<string>());
  useEffect(() => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const counts = new Map<string, number>();
    const placing: Moved = {};
    for (const [instance, consumer] of Object.entries(addedFor)) {
      const added = byId.get(instance);
      const into = byId.get(consumer);
      const index = counts.get(consumer) ?? 0;
      counts.set(consumer, index + 1);
      // Only a box: what has members (a frame) stays where they are.
      if (!added || placedAbove.current.has(instance) || nodes.some((node) => node.parent === instance)) continue;
      placedAbove.current.add(instance);
      const position = freeSpot(added, nodes, moved, into ? above(added, into, byId, index, moved) : undefined);
      placing[instance] = position;
      const parent = added.parent ? byId.get(added.parent) : undefined;
      if (parent) {
        const outer = parent.parent ? byId.get(parent.parent) : undefined;
        const old = placing[parent.id] ?? moved[parent.id];
        const next = {
          x: old?.x ?? parent.x - (outer?.x ?? 0), y: old?.y ?? parent.y - (outer?.y ?? 0),
          width: Math.max(parent.width, old?.width ?? 0, position.x + added.width + INSET.side),
          height: Math.max(parent.height, old?.height ?? 0, position.y + added.height + (typeOf(parent) === "frame" ? FOOT + FRAME_INNER_GAP : INSET.side)),
        };
        if (next.width > Math.max(parent.width, old?.width ?? 0) || next.height > Math.max(parent.height, old?.height ?? 0)) placing[parent.id] = next;
      }
    }
    if (Object.keys(placing).length) keep((items) => ({ ...items, ...placing }));
  }, [addedFor, nodes, keep, moved]);
  // What React Flow moved or made larger besides what was dragged (a parent grown
  // round a frame, its members shifted with it): kept too, or a redraw undoes it.
  const flowRef = useRef<ReactFlowInstance<Node<Data>> | null>(null);
  // `shrunk`: a frame or area just made smaller, which takes in what is in it first.
  const withGrown = useCallback((items: Moved, shrunk?: string): Moved => {
    const expected = new Map(drawn(nodes, items, onOpen).map((item) => [item.id, item]));
    const now = new Map((flowRef.current?.getNodes() ?? []).filter((item) => expected.has(item.id)).map((item) => [item.id, {
      x: item.position.x, y: item.position.y,
      width: item.measured?.width ?? item.width ?? 0, height: item.measured?.height ?? item.height ?? 0 }]));
    const byId = new Map(nodes.map((node) => [node.id, node]));
    // Made smaller: what is in it moves back inside, a frame or area in it made smaller too (never below its
    // laid-out size), from the outermost in.
    const contract = (id: string) => {
      const outer = now.get(id);
      const frame = byId.get(id);
      if (!outer || !frame) return;
      const [[left, top], [right, bottom]] = insideOf(frame, outer.width, outer.height);
      for (const member of nodes.filter((item) => item.parent === id)) {
        const inner = now.get(member.id);
        if (!inner) continue;
        const area = typeOf(member) !== "box";
        if (area) {
          inner.width = Math.max(member.width, Math.min(inner.width, right - left));
          inner.height = Math.max(member.height, Math.min(inner.height, bottom - top));
        }
        inner.x = Math.min(Math.max(inner.x, left), Math.max(left, right - inner.width));
        inner.y = Math.min(Math.max(inner.y, top), Math.max(top, bottom - inner.height));
        if (area) contract(member.id);
      }
    };
    if (shrunk) contract(shrunk);
    // Every frame or area holds what is in it, clear of its titles: grown from the innermost out.
    const depth = (node: CanvasNode): number => (node.parent && byId.has(node.parent) ? 1 + depth(byId.get(node.parent)!) : 0);
    for (const node of [...nodes].sort((a, b) => depth(b) - depth(a))) {
      const parent = node.parent ? byId.get(node.parent) : undefined;
      const inner = now.get(node.id);
      const outer = parent && now.get(parent.id);
      // A panel is drawn round what is in it (`fittedPanels`): never grown here.
      if (!parent || !inner || !outer || parent.kind === "panel") continue;
      const [[left, top], [right, bottom]] = insideOf(parent, outer.width, outer.height);
      // Past its left or top: the parent grows that way, what is in it staying where it is on the canvas.
      const dx = Math.max(0, left - inner.x);
      const dy = Math.max(0, top - inner.y);
      if (dx || dy) {
        outer.x -= dx;
        outer.y -= dy;
        outer.width += dx;
        outer.height += dy;
        for (const member of nodes) {
          const placed = member.parent === parent.id ? now.get(member.id) : undefined;
          if (placed) {
            placed.x += dx;
            placed.y += dy;
          }
        }
      }
      outer.width += Math.max(0, inner.x + inner.width - (right + dx));
      outer.height += Math.max(0, inner.y + inner.height - (bottom + dy));
    }
    const next = { ...items };
    for (const [id, item] of now) {
      // A panel and what is in it: kept only as dragged (`onNodeDragStop`), the panel sized from them.
      const node = byId.get(id);
      if (node?.kind === "panel" || (node?.parent && byId.get(node.parent)?.kind === "panel")) continue;
      const was = expected.get(id)!;
      const resized = Math.abs(item.width - (was.width ?? 0)) > 0.5 || Math.abs(item.height - (was.height ?? 0)) > 0.5;
      const shifted = Math.abs(item.x - was.position.x) > 0.5 || Math.abs(item.y - was.position.y) > 0.5;
      if (resized || shifted) next[id] = { ...next[id], x: item.x, y: item.y, ...(resized ? { width: item.width, height: item.height } : {}) };
    }
    return next;
  }, [nodes, onOpen]);
  const onResized = useCallback((id: string, placed: Placed) => {
    onLayoutAction?.(localStorage.getItem(storageKey(session)));
    keep((items) => {
    const node = nodes.find((item) => item.id === id);
    const before = { width: Math.max(node?.width ?? 0, items[id]?.width ?? 0), height: Math.max(node?.height ?? 0, items[id]?.height ?? 0) };
    const smaller = (placed.width ?? before.width) < before.width - 0.5 || (placed.height ?? before.height) < before.height - 0.5;
    return withGrown({ ...items, [id]: placed }, smaller ? id : undefined);
    });
  }, [keep, withGrown, nodes, onLayoutAction, session]);
  const [shown, setShown, onNodesChange] = useNodesState(drawn(nodes, moved, onOpen, editing, onResized));
  useEffect(() => setShown(drawn(nodes, moved, onOpen, editing, onResized)), [nodes, moved, onOpen, editing, onResized, setShown]);
  // Only while dragged: a parent cannot be made smaller than a child that grows it.
  const onNodeDragStart = useCallback((_event: unknown, node: Node<Data>, dragged: Node<Data>[]) => {
    const ids = new Set([node.id, ...dragged.map((item) => item.id)]);
    setShown((items) => items.map((item) => (ids.has(item.id) && item.parentId ? { ...item, expandParent: true } : item)));
  }, [setShown]);
  const onNodeDragStop = useCallback(
    (_event: unknown, node: Node<Data>, dragged: Node<Data>[]) => {
      onLayoutAction?.(localStorage.getItem(storageKey(session)));
      keep((items) => {
      const next = { ...items };
      // Where it was drawn is where its panel's tightening put it: kept as before that.
      const shiftOf = (id: string | undefined) => (id && flowRef.current?.getNode(id)?.data.shift) || { x: 0, y: 0 };
      for (const each of dragged.length ? dragged : [node]) {
        const own = shiftOf(each.id);
        const parent = shiftOf(each.parentId);
        // Moved, a frame or area keeps the size it was made.
        next[each.id] = { ...next[each.id], x: each.position.x - own.x + parent.x, y: each.position.y - own.y + parent.y };
      }
      return withGrown(next);
      });
    },
    [keep, withGrown, onLayoutAction, session],
  );
  const [flow, setFlow] = useState<ReactFlowInstance<Node<Data>> | null>(null);
  const reset = () => {
    onLayoutAction?.(localStorage.getItem(storageKey(session)));
    localStorage.removeItem(storageKey(session));
    setMoved({});
    // Back where the layout put them, all in view.
    requestAnimationFrame(() => void flow?.fitView());
  };
  const pointed = focus && "node" in focus ? focus.node : null;
  const visible = useMemo(
    () =>
      edges.filter(
        // What is asked for, or shown while pointed at, shows with one of its ends pointed at.
        (edge) => (orderWires || edge.kind !== "order")
          && (edge.source === pointed || edge.target === pointed || (!edge.onRequest && !edge.whenPointed)),
      ),
    [edges, pointed, orderWires],
  );
  // What is pointed at: its edges, and the nodes at their ends.
  const lit = useMemo(() => {
    if (!focus) return null;
    const chosen = visible.filter((edge) => ("edge" in focus ? edge.id === focus.edge : edge.source === focus.node || edge.target === focus.node));
    const ends = new Set(chosen.flatMap((edge) => [edge.source, edge.target]));
    if ("node" in focus) ends.add(focus.node);
    return { edges: new Set(chosen.map((edge) => edge.id)), nodes: ends };
  }, [focus, visible]);
  // The step whose run order is pointed at: its wire, order pin and marker lit; chosen, shown.
  const runOrder = useMemo(() => {
    const step = focus && "edge" in focus && focus.edge.startsWith("order-") ? focus.edge.slice("order-".length)
      : focus && "node" in focus && nodes.some((node) => node.id === focus.node && node.kind === "step") ? focus.node : null;
    // Its wire when drawn (lighting the step at its end too), else the step itself.
    const point = (name: string | null) => setFocus(name === null ? null
      : orderWires && edges.some((edge) => edge.id === `order-${name}`) ? { edge: `order-${name}` } : { node: name });
    return {
      lit: step,
      point,
      choose: (name: string) => {
        point(name);
        void flow?.fitView({ nodes: [{ id: name }], duration: 200, maxZoom: flow.getZoom() });
      },
    };
  }, [focus, nodes, edges, flow, orderWires]);
  // Where each node is now against where the layout put it: a route's points move with theirs,
  // and a route whose shape that breaks is routed again.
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
    const follow = (point: Point): Point => {
      const anchor = point.anchor ? laid.get(point.anchor) : undefined;
      if (!anchor || !byId.has(anchor.id)) return point;
      // A panel's routes move with it, not with its tightening round what is in it.
      const shift = byId.get(anchor.id)!.data.shift ?? { x: 0, y: 0 };
      const here = at(anchor.id);
      return { x: point.x + here.x - shift.x - anchor.x, y: point.y + here.y - shift.y - anchor.y };
    };
    // Each route as laid out where nothing it joins moved; else routed again round the cards where
    // they are now (at their laid-out size, which the pins are placed on), the frames as walls.
    const placed = (): Map<string, RoutedWire> => {
      const routes = visible.filter((edge) => edge.route).map((edge) => ({ id: edge.id, laid: edge.route!, moved: edge.route!.map(follow) }));
      // Cards at their laid-out size (which the pins are placed on); frames as large as they are now.
      const { cards, frames, framesRound } = routingShapes(nodes.filter((node) => byId.has(node.id)), (node) => {
        const shownNode = byId.get(node.id)!;
        return isFrame(node)
          ? { id: node.id, ...at(node.id), width: shownNode.measured?.width ?? shownNode.width ?? node.width,
            height: shownNode.measured?.height ?? shownNode.height ?? node.height }
          : { id: node.id, ...at(node.id), width: node.width, height: node.height };
      });
      const movedCards = new Set(nodes.filter((node) => !isFrame(node) && byId.has(node.id)).filter((node) => {
        const now = at(node.id);
        return Math.abs(now.x - node.x) > 0.5 || Math.abs(now.y - node.y) > 0.5;
      }).map((node) => node.id));
      return rerouteMoved(routes, cards, movedCards, frames, framesRound);
    };
    return placed();
  }, [nodes, shown, visible]);
  const lines = useMemo(
    () => [
      ...visible.map((edge) => edgeOf(edge, lit?.edges.has(edge.id) ?? false, lit !== null && !lit.edges.has(edge.id), follow.get(edge.id))),
    ],
    [visible, lit, follow],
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
          <Tooltip label={orderWires ? "Hide run order wires (keep the numbers)" : "Show run order wires"}>
            <Button size="compact-xs" variant={orderWires ? "light" : "default"} color="pink" aria-pressed={orderWires}
              onClick={() => setOrderWires((shown) => !shown)}>
              Order wires
            </Button>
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
        <RunOrderContext.Provider value={runOrder}>
        <WiringContext.Provider value={wiring ?? null}>
        {/* While editing, edges (drawn over the nodes, and more of them at the one pointed at) let the
            pointer through to the handles under them; the style takes the page's nonce, as the bridge's policy asks. */}
        {editing && <style nonce={styleNonce()}>{"[data-editing] .react-flow__edge:not(.keys-line), [data-editing] .react-flow__edge:not(.keys-line) *, [data-editing] .react-flow__edgelabel-renderer * { pointer-events: none !important; }"}</style>}
        <ReactFlow
          nodes={marked}
          edges={lines}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={onNodesChange}
          onNodeDragStart={onNodeDragStart}
          onNodeDragStop={onNodeDragStop}
          onEdgeMouseEnter={(_event, edge) => setFocus({ edge: edge.id })}
          onEdgeClick={(_event, edge) => {
            const line = edges.find((item) => item.id === edge.id);
            if (line?.keys) setKeysOf(line);
          }}
          onEdgeMouseLeave={() => setFocus(null)}
          onNodeMouseEnter={(_event, node) => node.type !== "area" && node.type !== "strip" && setFocus({ node: node.id })}
          onNodeMouseLeave={() => setFocus(null)}
          onInit={(instance) => { flowRef.current = instance; setFlow(instance); }}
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
          minZoom={0.1}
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
                {(
                  <>
                    <Text size="xs" fw={700} c="dimmed" mt={4}>Needs</Text>
                    <Group gap={6} wrap="nowrap">
                      <svg width={28} height={8} aria-hidden style={{ flex: "none" }}>
                        <line x1={0} y1={4} x2={28} y2={4} stroke={NEEDS_COLOUR} strokeWidth={2.5} />
                      </svg>
                      <Text size="xs">from a component to what needs it</Text>
                    </Group>
                    {WIRE_LEGEND.map(([state, label]) => (
                      <Group key={state} gap={6} wrap="nowrap">
                        <svg width={28} height={8} aria-hidden style={{ flex: "none" }}>
                          <circle cx={14} cy={4} r={3} fill={state === "wired" ? PIN_COLOURS[state] : "var(--mantine-color-body)"}
                            stroke={PIN_COLOURS[state]} strokeWidth={2} />
                        </svg>
                        <Text size="xs">{label}</Text>
                      </Group>
                    ))}
                  </>
                )}
              </Stack>
            </Paper>
            )}
          </Panel>
        </ReactFlow>
        </WiringContext.Provider>
        </RunOrderContext.Provider>
      </div>
      {keysOf && (
        <Modal opened onClose={() => setKeysOf(null)} title={`${keysOf.source} passes on to ${keysOf.target}`}>
          <List size="sm" ff="monospace" aria-label="Keys passed on">
            {keysOf.keys!.map((key) => <List.Item key={key}>{key}</List.Item>)}
          </List>
        </Modal>
      )}
    </Stack>
  );
}
