/** The session canvas drawn (React Flow): the nodes and edges
 * `canvasLayout` placed. Each node can be dragged, but not out of the
 * frame or panel it is in (where it was moved to is kept per session in
 * this browser; **Reset layout** forgets it). Pointing at an edge, or at a
 * node, brings out its edges and the nodes they join (pointing at a hook's
 * frame, also what it reads from the steps). Its own chunk, loaded with
 * the session page. */

import "@xyflow/react/dist/style.css";
import "./SessionCanvas.css";

import { ActionIcon, Badge, Button, Group, List, Modal, Paper, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { useShownScheme } from "../../ui/appearance";
import { ARROW_COLOURS, KIND_EDGES } from "../../ui/sessionPalette";
import { CATEGORY_COLOURS, FAULT_BORDER } from "../../ui/theme";
import { IconListDetails, IconSelector } from "@tabler/icons-react";
import {
  Background,
  BackgroundVariant,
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
  createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { IssueList, IssueStatusIcon, type IssueStatusProps } from "./IssueStatus";
import { keyTip, linkTip, needsTip, outputTip, type PinTip, reachOf } from "./pinTips";
import { type LaidRoute, type RoutedWire, stretched } from "./orthogonal";
import { type Point, routeAfter, sharedLength } from "./routes";
import { useRoutes } from "./useRoutes";
import { type CanvasEdge, type CanvasNode, type EdgeKind, FOOT, headOf, isFrame, RIBBON_TAB, RIBBON_WIDTH, routingShapes,
  type RunMarker, type Side, RUN_ORDER } from "./canvas";
import { type Pin, type PinState, type Wiring } from "./wiring";

type Data = {
  node: CanvasNode;
  /** The node the page has chosen (`SessionCanvas`'s `chosen`). */
  chosen?: boolean;
  /** A panel drawn tightened round what is in it: how far its origin moved for that. */
  shift?: { x: number; y: number };
  onOpen: (node: CanvasNode) => void;
};

/** What the nodes need to draw their pins and roles. */
export interface CanvasWiring {
  wiring: Wiring;
  /** An input pin clicked: `consumer`'s pin `pin`. */
  onPin: (consumer: string, pin: Pin) => void;
  /** A role opened, to choose what fills it (left out: its roles are not filled here). */
  onRole?: (role: string) => void;
}

const WiringContext = createContext<CanvasWiring | null>(null);

/** A node's handles: its spare output, what a new line is dragged from, and its inputs (the dependencies it declares). */
export const OUT = "out";
export const pinHandle = (pin: string) => `in-${pin}`;

const PIN_COLOURS: Record<PinState, string> = {
  wired: "var(--pin-wired)",
  role: "var(--pin-role)",
  auto: "var(--pin-auto)",
  unfilled: "var(--pin-unfilled)",
};

/** What goes out of a component. */
const OUTPUT_COLOUR = "var(--pin-output)";

/** A role's own colour (its border, its wires). */
const ROLE_COLOUR = "var(--mantine-color-cyan-6)";

const PIN_SIZE = 10;

/** A pin's ring in its colour: lit (glowing) while something is connected to it. */
const ring = (colour: string) =>
  ({ "--pin-colour": colour, background: "var(--mantine-color-body)", border: `2.5px solid ${colour}` }) as CSSProperties;
const pinClass = (connected: boolean) => `canvas-pin${connected ? " canvas-pin-connected" : ""}`;

/** A pin's tip: shown promptly when pointed at or focused, never in the way of a drag. */
function Tip({ tip, children }: { tip: PinTip; children: React.ReactElement }) {
  return (
    <Tooltip openDelay={80} withinPortal multiline maw={300} events={{ hover: true, focus: true, touch: false }}
      label={
        <Stack gap={6}>
          <Text size="xs" fw={700}>{tip.title}</Text>
          {tip.lines.map((line, at) => {
            const needs = tip.title.startsWith("Needs ");
            const label = at === 0 ? "Type and scope" : at === tip.lines.length - 1 ? "Connection" : "Description";
            return needs ? (
              <Stack key={at} gap={0} style={{ borderTop: "1px solid var(--mantine-color-default-border)", paddingTop: 5 }}>
                <Text size="xs" fw={600} c="dimmed">{label}</Text>
                <Text size="xs" style={{ overflowWrap: "anywhere" }}>{line}</Text>
              </Stack>
            ) : <Text key={at} size="xs" style={{ overflowWrap: "anywhere" }}>{line}</Text>;
          })}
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
          tabIndex={0} className={pinClass(Boolean(pin.with))}
          style={{
            ...reach(reachOf(pins, at, KEY_PIN)),
            position: "absolute", left: pin.x, top: pin.y, width: KEY_PIN, height: KEY_PIN, transform: "translate(-50%, -50%)",
            ...ring(pin.missing ? PIN_COLOURS.unfilled : pin.writes ? WRITE_PIN : READ_PIN),
            ...(pin.missing ? { background: PIN_COLOURS.unfilled } : {}),
            borderRadius: 2, zIndex: 2,
          }} />
        </Tip>
      ))}
    </>
  );
}
const KEY_PIN = 8;

/** A node's "needs" pins, where the layout put them (down a step's and a
 * hook's sides, in the top half; along a resource's top): a ring whose colour
 * says how it is filled (PIN_COLOURS), glowing unless nothing fills it, or
 * (dashed) an import not read here is only expected to. And
 * its outputs, a glowing ring per line out of it (in the bottom half; along a
 * resource's bottom), and an unlit one with a plus, what a new line is
 * dragged from. */
function Pins({ node }: { node: CanvasNode }) {
  const context = useContext(WiringContext);
  if (!context) return null;
  // A role nothing fills has no pins of its own; its wires start at its outputs.
  const pins = node.kind === "role" ? [] : context.wiring.pins.get(node.id) ?? [];
  const spare = context.wiring.categories.has(node.id);
  const outs = (node.outPoints ?? []).filter((point) => point.to);
  // Where each pin is (one laid out by percent: far from the others), then each output.
  const pointOf = (pin: Pin) => node.pinPoints?.find((item) => item.name === pin.name);
  const spareAt = node.outPoints?.find((point) => !point.to);
  const points = [...pins.map((pin, at) => pointOf(pin) ?? { x: 1e6 * (at + 1), y: 1e6 }), ...outs, ...(spareAt ? [spareAt] : [])];
  return (
    <>
      {pins.map((pin, at) => {
        const point = pointOf(pin);
        return (
        <Tip key={pin.name} tip={needsTip(pin)}>
        <Handle id={pinHandle(pin.name)} type="target" position={point ? SIDES[point.side] : Position.Top}
          aria-label={`Pin ${node.id}.${pin.name}`} tabIndex={0} className={pinClass(pin.state !== "unfilled" && !pin.unavailable && !pin.expectedFrom)}
          isConnectable={!node.checkpointImport}
          onClick={(event) => {
            event.stopPropagation();
            context.onPin(node.id, pin);
          }}
          style={{
            ...reach(reachOf(points, at, PIN_SIZE)),
            ...(point ? alongSide(point) : { left: `${(100 * (at + 1)) / (pins.length + 1)}%` }),
            width: PIN_SIZE, height: PIN_SIZE, cursor: "pointer",
            ...ring(pin.unavailable ? "var(--mantine-color-orange-5)" : PIN_COLOURS[pin.state]),
            ...(pin.expectedFrom ? { borderStyle: "dashed" } : {}),
          }} />
        </Tip>
        );
      })}
      {outs.map((point, at) => (
        <Tip key={`${point.to!.consumer}.${point.to!.pin}`} tip={linkTip(node.label, point.to!)}>
        <div className={pinClass(true)} tabIndex={0} aria-label={`Output ${node.id} to ${point.to!.consumer}.${point.to!.pin}`}
          style={{
            ...reach(reachOf(points, pins.length + at, PIN_SIZE)),
            position: "absolute", left: point.x, top: point.y, width: PIN_SIZE, height: PIN_SIZE, transform: "translate(-50%, -50%)",
            borderRadius: "50%", ...ring(OUTPUT_COLOUR), zIndex: 2,
          }} />
        </Tip>
      ))}
      {spare && (
        <Tip tip={outputTip(node.id, context.wiring.categories.get(node.id))}>
        <Handle id={OUT} type="source" position={spareAt ? SIDES[spareAt.side] : Position.Bottom}
          className="canvas-pin canvas-spare" tabIndex={0} aria-label={`Output ${node.id}`}
          style={{ ...reach(spareAt ? reachOf(points, points.length - 1, PIN_SIZE) : 4), ...(spareAt ? alongSide(spareAt) : {}),
            width: PIN_SIZE, height: PIN_SIZE, background: "var(--mantine-color-body)", border: `1.5px solid ${OUTPUT_COLOUR}`, color: OUTPUT_COLOUR }}>
          <ActionGlyph action="insert" size={7} stroke={4} style={{ pointerEvents: "none" }} />
        </Handle>
        </Tip>
      )}
    </>
  );
}

/** A handle's place along its side (the handle's own position puts it on the edge). */
const alongSide = (point: { side: Side; x: number; y: number }): CSSProperties =>
  point.side === "left" || point.side === "right" ? { top: point.y } : { left: point.x };

/** A role's band across the top of the card filling it (or of its box,
 * when nothing does): the role, and whether the session uses it. */
function RoleBand({ role, filler, onOpen }: {
  role: string; filler: string | null;
  /** A role nothing fills: its band opens it (what it is, what may fill it). */
  onOpen?: () => void;
}) {
  const title = useRoleTitle(role, filler);
  if (!title) return null;
  return (
    <div className="nodrag" onClick={(event) => event.stopPropagation()}
      style={{ margin: "-6px calc(-1 * var(--mantine-spacing-xs)) 0", padding: "1px var(--mantine-spacing-xs)",
        background: title.background, borderRadius: "var(--mantine-radius-sm) var(--mantine-radius-sm) 0 0" }}>
      {onOpen ? <UnstyledButton aria-label={`Open role ${role}`} onClick={onOpen} w="100%">{title.text}</UnstyledButton> : title.text}
    </div>
  );
}

/** A role's title, filled in its colour (dimmer when the session does not
 * use it): the role, whether it is used, and whether it is filled by name. */
function useRoleTitle(role: string, filler: string | null) {
  const context = useContext(WiringContext);
  if (!context) return null;
  const object = context.wiring.roles.find((item) => item.name === role);
  const unused = object !== undefined && !object.used;
  return {
    background: unused ? `color-mix(in srgb, ${ROLE_COLOUR} 45%, var(--mantine-color-dimmed))` : ROLE_COLOUR,
    text: (
      <Text size="xs" fw={700} c="var(--mantine-color-body)" data-role-title={unused ? "unused" : "used"}
        style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        role · {role}{unused ? " · not used" : ""}{object && !object.bound && filler ? " · by name" : ""}
      </Text>
    ),
  };
}

/** What a role's card is clicked for: its dialog, where what fills it is chosen. */
function RoleSelector({ role, filler, width }: { role: string; filler: string | null; width?: number }) {
  const onRole = useContext(WiringContext)?.onRole;
  if (!onRole) return null;
  return (
    <Button size="compact-xs" variant="default" fullWidth={width === undefined} w={width} className="nodrag" justify="space-between" style={{ flexShrink: 0 }}
      aria-label={`Fill the role ${role}`} title={filler ? `${role} is filled by ${filler}: choose another` : `Choose what fills ${role}`}
      rightSection={<IconSelector size={12} />} onClick={(event) => { event.stopPropagation(); onRole(role); }}>
      {filler ? "change" : "choose what fills it"}
    </Button>
  );
}

const SIDES: Record<Side, Position> = { top: Position.Top, bottom: Position.Bottom, left: Position.Left, right: Position.Right };

const FILL: Partial<Record<CanvasNode["kind"], string>> = {
  step: "var(--fill-step)",
  hook: `var(--mantine-color-${CATEGORY_COLOURS.hook}-light)`,
  "session-hook": `var(--mantine-color-${CATEGORY_COLOURS.hook}-light)`,
  resource: "var(--fill-resource)",
};

/** Each box's boundary: lit, as a neon line, in its category's colour (SessionCanvas.css, per colour scheme). */
const EDGE_OF: Partial<Record<CanvasNode["kind"], string>> = {
  step: KIND_EDGES.step,
  hook: KIND_EDGES.hook,
  "session-hook": KIND_EDGES.hook,
  resource: KIND_EDGES.resource,
};

const PANEL_TINT: Record<string, string> = {
  shared: "color-mix(in srgb, var(--edge-shared) 12%, transparent)",
  own: "var(--mantine-color-blue-light)",
};

/** A write pin's border. */
const WRITE_PIN = "var(--pin-write)";
/** A read pin's border. */
const READ_PIN = "var(--pin-read)";

/** Needs lines share a colour; the pin shows how it is filled. */
const NEEDS_COLOUR = ARROW_COLOURS.requires;

/** Each kind of line's colour: the session graph's palette (`ui/sessionPalette`). */
const EDGE_COLOURS: Record<EdgeKind, string> = ARROW_COLOURS;

const DASHES: Partial<Record<EdgeKind, string>> = { reads: "6 4", wraps: "2 4", companion: "2 4" };

/** A line with no room to keep the routing rules (through a card, or a frame crossed again). */
const PINCHED_COLOUR = "var(--mantine-color-red-6)";

const WIRE_LEGEND: [PinState, string][] = [
  ["wired", "wired here (this component's binding)"],
  ["role", "filled by a role"],
  ["auto", "filled automatically by the component of its name"],
  ["unfilled", "nothing fills it"],
];

/** A wire from an import only expected to bring what is needed. */
const EXPECTED_DASHES = "3 4";

const LEGEND: [EdgeKind, string][] = [
  ["reads", "passes keys on (write pin to read pin; hover or click: which)"],
  ["companion", "brings along (while one end is pointed at)"],
];

/** The run order's numbers: which step is pointed at (its card and number
 * lit), and pointing at or choosing one. */
const RunOrderContext = createContext<{ lit: string | null; point: (step: string | null) => void; choose: (step: string) => void } | null>(null);

const ordinal = (number: number) => `${number}${["th", "st", "nd", "rd"][number % 100 >= 11 && number % 100 <= 13 ? 0 : Math.min(number % 10, 4) % 4] ?? "th"}`;

/** Where a step's card is cut by the run order ribbon: its number (a "?"
 * while its order is pending), ringed red when its step is. Pointed at, it
 * lights its card; chosen, it shows it. */
function RunNumber({ marker }: { marker: RunMarker }) {
  const context = useContext(RunOrderContext);
  const lit = context?.lit === marker.step;
  const tip = marker.number === null ? `${marker.step}: order pending. ${marker.reason ?? ""}`.trim() : `${marker.step} runs ${ordinal(marker.number)}`;
  return (
    <Tooltip label={tip} openDelay={80} withinPortal multiline maw={280} events={{ hover: true, focus: true, touch: false }}>
      <UnstyledButton aria-label={tip} className="run-number" data-lit={lit || undefined} data-problem={marker.problem || undefined}
        style={{ left: RIBBON_TAB, width: RIBBON_WIDTH }}
        onFocus={() => context?.point(marker.step)} onBlur={() => context?.point(null)}
        onClick={(event) => {
          event.stopPropagation();
          context?.choose(marker.step);
        }}>
        {marker.number ?? "?"}
      </UnstyledButton>
    </Tooltip>
  );
}

/** The run order ribbon, behind the steps' cards: down all of them, in the
 * order they run (from the graph's step list; never reordered here), the
 * steps whose order is pending under a break. */
function RunOrder({ data }: NodeProps<Node<Data>>) {
  const { node } = data;
  const firstPending = (node.markers ?? []).find((marker) => marker.number === null);
  return (
    <div role="group" aria-label="Run order" className="run-ribbon" style={{ width: node.width, height: node.height }}>
      <Handles />
      <span className="run-ribbon-title run-ribbon-head" aria-hidden>Run<br />order</span>
      {firstPending && (
        <span className="run-ribbon-title" style={{ top: firstPending.y - firstPending.height / 2 - 30 }}>Order<br />pending</span>
      )}
    </div>
  );
}

/** The ribbon's glow and lit edges, one piece above the cards it cuts (behind them it would be cut off). */
function RunOrderGlow({ data }: NodeProps<Node<Data>>) {
  return <div aria-hidden className="run-ribbon-glow" style={{ width: data.node.width, height: data.node.height }} />;
}

/** A handle on every side, to and from (an edge picks its sides): never
 * connected by hand (pins are). */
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
      {node.checkpointImport && (
        <Badge size="xs" variant="light" color={node.checkpointImport.refused ? "red" : node.checkpointImport.problem ? "orange" : "violet"}
          title={node.checkpointImport.problem ?? node.checkpointImport.at_launch ?? (node.importedWith && `Imported with ${node.importedWith}`)}>
          {node.checkpointImport.refused ? "Import refused" : node.checkpointImport.problem ? "Checkpoint unavailable" : node.checkpointImport.at_launch ? "Checkpoint given at launch"
            : node.importedWith ? "Auto-imported" : "Checkpoint import"}
        </Badge>
      )}
      {node.group === "shared" && !node.checkpointImport && (
        <Badge size="xs" variant="light" color="gray">
          shared{node.sharedWith ? ` · ${node.sharedWith}` : ""}
        </Badge>
      )}
      {node.changedHere && !node.checkpointImport && (
        <Badge size="xs" variant="light" color="orange" title="Shared, with changes in this session's file">
          changed here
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
      {node.deprecations && (
        <Badge size="xs" variant="light" color="orange" tt="none" title={node.deprecations.join("\n")}>
          deprecated setting{node.deprecations.length === 1 ? "" : "s"}
        </Badge>
      )}
      {node.changed > 0 && (
        <Badge size="xs" variant="filled" color="orange">
          {node.changed} changed
        </Badge>
      )}
      {node.codeDeprecations && !node.keysUnknown && (
        <Badge size="xs" variant="light" color="orange" tt="none" title={node.codeDeprecations.join("\n")}>
          deprecated code
        </Badge>
      )}
      {node.orderUnknown && <Badge size="xs" variant="outline" color="gray" title={node.orderUnknown}>order pending</Badge>}
      {node.keysUnknown && (
        <Badge size="xs" variant={node.keysAtLaunch ? "outline" : "light"} color={node.keysAtLaunch ? "gray" : "orange"} title={node.keysUnknown}>
          keys unknown
        </Badge>
      )}
    </Group>
  );
}

function Box({ data }: NodeProps<Node<Data>>) {
  const { node, onOpen, chosen } = data;
  const unfilledRole = node.kind === "role";
  const filler = unfilledRole ? null : node.id;
  // A step's card: a tab, where the run order ribbon cuts it, and what it says.
  const cut = node.marker ? RIBBON_TAB + RIBBON_WIDTH : 0;
  const look: CSSProperties = {
    // A role nothing fills: its category's look (a resource's, a hook's, a step's).
    background: FILL[unfilledRole ? (node.component as CanvasNode["kind"]) : node.kind],
    border: node.problems ? FAULT_BORDER
      : unfilledRole ? "3px double var(--mantine-color-red-6)"
        : `2px solid ${EDGE_OF[node.kind] ?? "var(--mantine-color-default-border)"}`,
    // What fills a role: a second line, inside its boundary.
    ...(node.role && !unfilledRole && !node.problems
      ? { boxShadow: `inset 0 0 0 2px var(--mantine-color-body), inset 0 0 0 4px ${ROLE_COLOUR}` } : {}),
  };
  return (
    <>
      <Handles />
      <Pins node={node} />
      <KeyPins node={node} />
      {node.marker && (
        <>
          <div aria-hidden style={{ ...look, position: "absolute", left: 0, top: 0, width: RIBBON_TAB, height: node.height,
            borderRight: "none", borderRadius: "var(--mantine-radius-sm) 0 0 var(--mantine-radius-sm)" }} />
          <RunNumber marker={node.marker} />
        </>
      )}
      <Stack
        gap={4}
        w={node.width - cut}
        h={node.height}
        ml={cut}
        justify={node.marker && !node.role ? "center" : undefined}
        px="xs"
        py={6}
        style={{ ...look, ...(node.marker ? { borderLeft: "none", borderRadius: "0 var(--mantine-radius-sm) var(--mantine-radius-sm) 0" }
          : { borderRadius: "var(--mantine-radius-sm)" }) }}
      >
        {node.role && <RoleBand role={node.role} filler={filler} onOpen={unfilledRole ? () => onOpen(node) : undefined} />}
        {!unfilledRole && (
          <UnstyledButton
            aria-label={`Open ${node.label}`}
            aria-current={chosen || undefined}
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
        {node.role && <RoleSelector role={node.role} filler={filler} />}
      </Stack>
    </>
  );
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
        borderRadius: "var(--mantine-radius-md)",
        position: "relative",
      }}
    >
      {/* The border apart, so that the pins are placed from the frame's own edges. */}
      <div aria-hidden style={{ position: "absolute", inset: 0, pointerEvents: "none", borderRadius: "var(--mantine-radius-md)",
        border: node.problems ? FAULT_BORDER
          : node.role ? `4px double ${ROLE_COLOUR}` : `2px solid ${KIND_EDGES.hook}` }} />
      <Handles />
      <Pins node={node} />
      <KeyPins node={node} />
      <Group gap={6} px={8} h={headOf(node)} wrap="nowrap" align="center" style={BAR}>
        <UnstyledButton aria-label={`Open ${node.label}`} onClick={() => onOpen(node)}>
          <Text size="xs" fw={700} c="var(--mantine-color-bright)" style={{ whiteSpace: "nowrap" }}>
            {node.label} · before
          </Text>
        </UnstyledButton>
        <Chips node={node} />
        {node.role && <FrameRole role={node.role} filler={node.id} />}
      </Group>
      <Text size="xs" c="var(--mantine-color-bright)" fw={600} px={8}
        style={{ ...BAR, borderBottom: undefined, borderTop: BAR.borderBottom, borderRadius: "0 0 var(--mantine-radius-md) var(--mantine-radius-md)",
          position: "absolute", bottom: 0, left: 0, right: 0,
          height: FOOT, lineHeight: `${FOOT}px` }}>
        {node.label} · after
      </Text>
    </div>
  );
}

/** A frame's before and after bars: tinted, an edge on the steps' side (where the key pins are). */
const BAR = { background: FILL.hook, borderBottom: `1px solid ${KIND_EDGES.hook}`,
  borderRadius: "var(--mantine-radius-md) var(--mantine-radius-md) 0 0" } as const;

/** A hook role and what opens it in its frame's title, on one line. */
function FrameRole({ role, filler }: { role: string; filler: string }) {
  const context = useContext(WiringContext);
  const title = useRoleTitle(role, filler);
  if (!context || !title) return null;
  return (
    <Group gap={4} wrap="nowrap" className="nodrag" onClick={(event) => event.stopPropagation()}>
      <div style={{ background: title.background, padding: "1px 6px", borderRadius: "var(--mantine-radius-sm)" }}>{title.text}</div>
      <RoleSelector role={role} filler={filler} width={170} />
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
      title={node.origin}
      style={{
        width: "100%",
        height: "100%",
        background: tier ? undefined : PANEL_TINT[node.group ?? "defaults"],
        border: tier ? "1px dashed var(--edge-tier)" : `2px solid var(--edge-${node.group ?? "own"})`,
        borderRadius: "var(--mantine-radius-md)",
      }}
    >
      <Text size="xs" fw={700} c="dimmed" tt="uppercase" px={10} py={6}>
        {node.label}
      </Text>
    </div>
  );
}

const NODE_TYPES = { box: Box, frame: Frame, area: Area, strip: RunOrder, glow: RunOrderGlow };

/** The glow's node: drawn with the ribbon, not one of the layout's. */
const GLOW = `${RUN_ORDER}-glow`;
/** Above every card, a chosen one too (React Flow raises it by 1000); below a lit line. */
const GLOW_LEVEL = 1900;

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

type RouteData = Style & { points: Point[]; pinched?: boolean; split?: Point };
/** How far before its split a line's own part starts: the corner it turns there. */
const SPLIT_LEAD = 6;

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
  const { points, colour, faded, split } = data!;
  const across = points.slice(1).map((point, at) => [points[at]!, point] as const).filter(([a, b]) => Math.abs(a.y - b.y) < 0.5);
  const longest = across.sort(([a, b], [c, d]) => Math.abs(d.x - c.x) - Math.abs(b.x - a.x))[0];
  return (
    <>
      <Line id={id} path={rounded(points)} markerEnd={markerEnd} style={style} data={data!} />
      {split && <circle className="keys-split" cx={split.x} cy={split.y} r={3.5} fill={colour} opacity={style?.opacity}
        style={{ pointerEvents: "none" }} />}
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

/** A line from just outside the pin it leaves to just outside the one it reaches. */
function clearOfPins(points: Point[], size: number): Point[] {
  const back = (from: Point, to: Point): Point => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const by = Math.min(size / 2 + 2, length / 2) / (length || 1);
    return { ...from, x: from.x + (to.x - from.x) * by, y: from.y + (to.y - from.y) * by };
  };
  return points.length < 2 ? points : [back(points[0]!, points[1]!), ...points.slice(1, -1), back(points.at(-1)!, points.at(-2)!)];
}

/** Each of `lines` in a bundle -> how far along its route another, drawn as it is (`like`), already draws it: from
 * there on it is its own. */
export function drawnBefore(lines: CanvasEdge[], wires: ReadonlyMap<string, RoutedWire>, like: (id: string) => string): Map<string, number> {
  const found = new Map<string, number>();
  const drawn = new Map<string, Point[][]>();
  for (const line of lines) {
    const wire = wires.get(line.id);
    if (!line.bundle || !wire || wire.pinched) continue;
    const key = `${like(line.id)} ${line.bundle}`;
    const before = drawn.get(key) ?? [];
    if (before.length) found.set(line.id, Math.max(...before.map((points) => sharedLength(points, wire.points))));
    drawn.set(key, [...before, wire.points]);
  }
  return found;
}

/** An edge drawn; a "needs" edge runs from what is needed into its consumer's pin. `before`: how much of it another
 * line of its bundle draws (none: all of it is its own). */
function edgeOf(edge: CanvasEdge, lit: boolean, faded: boolean, placed: RoutedWire | undefined, before?: number): Edge {
  const needs = edge.kind === "requires";
  const colour = needs ? NEEDS_COLOUR : EDGE_COLOURS[edge.kind];
  // Routed from what needs; drawn from what is needed into the pin.
  const points = placed ? (needs ? clearOfPins([...placed.points].reverse(), PIN_SIZE)
    : edge.kind === "reads" ? routeAfter(clearOfPins(placed.points, KEY_PIN), Math.max(0, (before ?? 0) - SPLIT_LEAD - KEY_PIN / 2 - 2))
      : placed.points) : undefined;
  const split = before && placed ? routeAfter(placed.points, before)[0] : undefined;
  const pinched = placed?.pinched ?? false;
  const route = points ? { points, colour: pinched ? PINCHED_COLOUR : colour, faded, lit, pinched, split } : undefined;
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
    label: edge.keys ? (lit && before === undefined ? keysSummary(edge.keys) : undefined) : edge.label,
    ...(edge.keys ? { className: "keys-line" } : {}),
    labelShowBg: true,
    labelBgPadding: [4, 2],
    labelBgStyle: { fill: "var(--mantine-color-body)", opacity: faded ? 0.25 : 1 },
    labelStyle: { fill: colour, fontSize: 11, fontWeight: 600, opacity: faded ? 0.25 : 1 },
    markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 12, height: 12 },
    style: {
      stroke: colour,
      strokeWidth: 2,
      ...(pinched ? { stroke: PINCHED_COLOUR } : {}),
      strokeDasharray: pinched ? "5 4" : edge.expected ? EXPECTED_DASHES : needs ? undefined : DASHES[edge.kind],
      opacity: faded ? 0.2 : edge.kind === "reads" && !lit ? 0.6 : 1,
    },
  };
}

/** The wires into every pin: from what fills it (an unfilled role's node
 * for a role nothing fills), solid when wired here, dashed when filled as
 * the session says. */
/** Where a node was moved to (in its parent); a frame or area made larger, its size too. */
type Placed = { x: number; y: number; width?: number; height?: number; parent?: string };

/** How far above the frames round a consumer a dependency added for it goes. */
const ABOVE = 40;
/** How far from its parent's edges (below its title) a node is kept. */
const INSET = { side: 10, top: 30 };

/** Whether a node is where the layout puts it: the steps, their ribbon, and what is inside the iteration's outermost
 * frame, which is dragged as one. */
const fixed = (node: CanvasNode) =>
  node.kind === "step" || node.kind === "run-order" ||
  (node.parent !== undefined && node.kind !== "panel" && !node.parent.startsWith("panel-"));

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
  const top = parent ? INSET.top : 0;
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
  for (const panel of nodes.filter((node) => node.kind === "panel").reverse()) {
    const inside = nodes.filter((node) => node.parent === panel.id);
    if (inside.length === 0) continue;
    const laid = inside.map((node) => ({ x: node.x - panel.x, y: node.y - panel.y, width: node.width, height: node.height }));
    const now = inside.map((node, index) => {
      const original = laid[index]!;
      const placed = moved[node.id] ?? original;
      const fit = fitted.get(node.id);
      return {
        x: placed.x + (fit?.shift.x ?? 0),
        y: placed.y + (fit?.shift.y ?? 0),
        width: fit?.width ?? original.width,
        height: fit?.height ?? original.height,
      };
    });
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
 * where they were moved to; never dragged out of their panel; a panel
 * round what is in it (`fittedPanels`). */
function drawn(nodes: CanvasNode[], moved: Moved, onOpen: (node: CanvasNode) => void): Node<Data>[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const panels = fittedPanels(nodes, moved);
  return nodes.flatMap((node): Node<Data>[] => {
    const parent = node.parent ? byId.get(node.parent) : undefined;
    const area = node.kind === "tier" || node.kind === "panel" || typeOf(node) === "frame";
    const placed = moved[node.id];
    const fit = panels.get(node.id);
    // In a tightened panel: as far back as its origin moved.
    const back = parent ? panels.get(parent.id)?.shift ?? { x: 0, y: 0 } : { x: 0, y: 0 };
    const at = placed ? { x: placed.x, y: placed.y } : { x: node.x - (parent?.x ?? 0), y: node.y - (parent?.y ?? 0) };
    const item: Node<Data> = {
      id: node.id,
      type: typeOf(node),
      parentId: parent?.id,
      // In a panel: never past its left or top; dragged (`onNodeDragStart`), it grows the panel as it goes.
      extent: parent && !fixed(node) ? [[2, INSET.top - 4], [Infinity, Infinity]] : undefined,
      position: { x: at.x + (fit?.shift.x ?? 0) - back.x, y: at.y + (fit?.shift.y ?? 0) - back.y },
      data: { node, onOpen, ...(fit ? { shift: fit.shift } : {}) },
      // A panel as large as what is in it; a frame or tier keeps the size it was made (never below its laid-out one).
      width: fit ? fit.width : Math.max(node.width, placed?.width ?? 0),
      height: fit ? fit.height : Math.max(node.height, placed?.height ?? 0),
      // Only a component the session writes is removed (Delete), never a default, the settings or an area.
      // An import is, by the resource it names (what that brings has no entry, and goes with it).
      deletable: node.entry !== undefined && !area && node.checkpointImport?.path.length !== 1,
      ...(fixed(node) ? { draggable: false } : {}),
      // The run order ribbon: under the cards it cuts.
      ...(node.kind === "run-order" ? { selectable: false } : {}),
      zIndex: area ? (node.kind === "panel" && node.parent ? 1 : 0) : node.kind === "run-order" ? 5 : 10,
    };
    if (node.kind !== "run-order") return [item];
    const glow = { ...item, id: GLOW, type: "glow", zIndex: GLOW_LEVEL, focusable: false, style: { pointerEvents: "none" as const } };
    return [item, glow];
  });
}

/** Where each node of `shown` is (`at`), and where a laid-out route's point, anchored to a node, is with it (`follow`). */
function following(nodes: CanvasNode[], shown: Node<Data>[]) {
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
  return { byId, at, follow };
}

/** How far zooming in on one node goes (beyond what a whole small drawing is shown at). */
const NODE_ZOOM = 1.8;
/** A zoom asked for follows the canvas resized this soon after (a panel beside it opening). */
const ZOOM_FOLLOWS_RESIZE_MS = 1000;
/** The chosen node: a steady ring in the primary colour, with a glow (a pointed-at one is LIT). */
const CHOSEN: CSSProperties = {
  outline: "3px solid var(--neon, var(--mantine-primary-color-filled))", outlineOffset: 3,
  borderRadius: "var(--mantine-radius-sm)", boxShadow: "0 0 0 7px color-mix(in srgb, var(--neon, var(--mantine-primary-color-filled)) 25%, transparent)",
};
const LIT: CSSProperties = { outline: "3px solid var(--neon-contrast, var(--mantine-color-yellow-5))", outlineOffset: 2, borderRadius: "var(--mantine-radius-sm)" };

export default function SessionCanvas({
  session,
  nodes,
  edges,
  settings,
  onOpen,
  bar,
  wiring,
  onWire,
  onRemove,
  addedFor = {},
  onLayoutAction,
  zoomTo,
  chosen = null,
  issues,
  ariaLabel = "Session canvas",
}: {
  /** The session file: where its nodes were moved to is kept by it. */
  session: string;
  /** What the page puts in the canvas's bar, left of its own controls. */
  bar?: ReactNode;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  /** The session's settings, opened from a button at the canvas's top left. */
  settings?: CanvasNode;
  ariaLabel?: string;
  onOpen: (node: CanvasNode) => void;
  /** Each component's pins and the roles. */
  wiring?: CanvasWiring;
  /** `filler`'s output dropped on `consumer`'s pin `pin` (only where it fits). */
  onWire?: (filler: string, consumer: string, pin: string) => void;
  /** Nodes deleted (Delete or Backspace). */
  onRemove?: (ids: string[]) => void;
  /** Dependencies just added, each for its consumer: drawn above it (once, as if moved there). */
  addedFor?: Record<string, string>;
  /** A user move, resize, or reset begins; the previous layout joins edit history. */
  onLayoutAction?: (before: string | null) => void;
  /** Zoom in on this node (null: everything in view), the first view included. A new object each
   * time it is asked for, so asking for the same node again zooms to it again. */
  zoomTo?: { node: string | null };
  /** The node the page has chosen (its form open beside the canvas, say): outlined. */
  chosen?: string | null;
  /** Its errors and warnings: an icon at the top right, and their list under it. */
  issues?: IssueStatusProps;
}) {
  const neon = useShownScheme() === "neon";
  const [legend, setLegend] = useState(false);
  const [focus, setFocus] = useState<Focus>(null);
  // A key line clicked: every key it passes on.
  const [keysOf, setKeysOf] = useState<CanvasEdge | null>(null);
  const [kept, setMoved] = useState<Moved>(() => readMoved(session));
  // What may be moved, where it was: an earlier place of what is fixed, or size of a frame, is not used.
  const moved = useMemo(() => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return Object.fromEntries(Object.entries(kept).flatMap(([id, placed]) => {
      const node = byId.get(id);
      if (!node || fixed(node)) return [];
      const parent = node.parent ? byId.get(node.parent) : undefined;
      if ((placed.parent || (parent?.kind === "panel" && parent.parent)) && placed.parent !== node.parent) return [];
      return [[id, node.kind === "panel" ? placed : { x: placed.x, y: placed.y }]];
    })) as Moved;
  }, [kept, nodes]);
  // Written at once, not when React next renders: a page left right after a drag keeps it.
  const keep = useCallback((change: (items: Moved) => Moved) => {
    const next = change(readMoved(session));
    localStorage.setItem(storageKey(session), JSON.stringify(next));
    setMoved(next);
  }, [session]);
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
      if (!added || fixed(added) || placedAbove.current.has(instance) || nodes.some((node) => node.parent === instance)) continue;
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
          height: Math.max(parent.height, old?.height ?? 0, position.y + added.height + INSET.side),
        };
        if (next.width > Math.max(parent.width, old?.width ?? 0) || next.height > Math.max(parent.height, old?.height ?? 0)) placing[parent.id] = next;
      }
    }
    if (Object.keys(placing).length) keep((items) => ({ ...items, ...placing }));
  }, [addedFor, nodes, keep, moved]);
  const flowRef = useRef<ReactFlowInstance<Node<Data>> | null>(null);
  const [shown, setShown, onNodesChange] = useNodesState(drawn(nodes, moved, onOpen));
  useEffect(() => setShown(drawn(nodes, moved, onOpen)), [nodes, moved, onOpen, setShown]);
  // Only while dragged: a parent cannot be made smaller than a child that grows it.
  const onNodeDragStart = useCallback((_event: unknown, node: Node<Data>, dragged: Node<Data>[]) => {
    const ids = new Set([node.id, ...dragged.map((item) => item.id)]);
    setShown((items) => items.map((item) => (ids.has(item.id) && item.parentId && item.draggable !== false ? { ...item, expandParent: true } : item)));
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
        // Moved, a panel keeps its size.
        next[each.id] = { ...next[each.id], parent: each.parentId,
          x: each.position.x - own.x + parent.x, y: each.position.y - own.y + parent.y };
      }
      return next;
      });
    },
    [keep, onLayoutAction, session],
  );
  const [flow, setFlow] = useState<ReactFlowInstance<Node<Data>> | null>(null);
  const reset = () => {
    onLayoutAction?.(localStorage.getItem(storageKey(session)));
    localStorage.removeItem(storageKey(session));
    setMoved({});
    // Back where the layout put them, all in view.
    requestAnimationFrame(() => void flow?.fitView());
  };
  // Asked to zoom: the first view is made so (by `fitViewOptions`); later asks, here. The canvas
  // resized soon after an ask (a panel beside it opened or closed) zooms again, to the new size.
  const firstZoom = useRef(zoomTo);
  const lastZoom = useRef<{ node: string | null; at: number } | null>(zoomTo ? { ...zoomTo, at: Date.now() } : null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const zoomed = useCallback((node: string | null) => {
    requestAnimationFrame(() => void flowRef.current?.fitView(node ? { nodes: [{ id: node }], duration: 200, maxZoom: NODE_ZOOM } : { duration: 200 }));
  }, []);
  useEffect(() => {
    if (!flow || !zoomTo || zoomTo === firstZoom.current) return;
    lastZoom.current = { node: zoomTo.node, at: Date.now() };
    zoomed(zoomTo.node);
  }, [flow, zoomTo, zoomed]);
  useEffect(() => {
    const element = canvasRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      const asked = lastZoom.current;
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      if (asked && Date.now() - asked.at < ZOOM_FOLLOWS_RESIZE_MS) zoomed(asked.node);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [zoomed]);
  const pointed = focus && "node" in focus ? focus.node : null;
  const visible = useMemo(
    () =>
      edges.filter(
        // What is asked for, or shown while pointed at, shows with one of its ends pointed at.
        (edge) => edge.source === pointed || edge.target === pointed || (!edge.onRequest && !edge.whenPointed),
      ),
    [edges, pointed],
  );
  // What is pointed at: its edges, and the nodes at their ends.
  const lit = useMemo(() => {
    if (!focus) return null;
    // A line: every end it splits off to.
    const bundle = "edge" in focus ? visible.find((edge) => edge.id === focus.edge)?.bundle : undefined;
    const chosen = visible.filter((edge) => ("edge" in focus ? edge.id === focus.edge || (bundle !== undefined && edge.bundle === bundle) : edge.source === focus.node || edge.target === focus.node));
    const ends = new Set(chosen.flatMap((edge) => [edge.source, edge.target]));
    if ("node" in focus) ends.add(focus.node);
    return { edges: new Set(chosen.map((edge) => edge.id)), nodes: ends };
  }, [focus, visible]);
  // The step whose card, or run order number, is pointed at: both lit; chosen, shown.
  const runOrder = useMemo(() => {
    const step = focus && "node" in focus && nodes.some((node) => node.id === focus.node && node.kind === "step") ? focus.node : null;
    const point = (name: string | null) => setFocus(name === null ? null : { node: name });
    return {
      lit: step,
      point,
      choose: (name: string) => {
        point(name);
        void flow?.fitView({ nodes: [{ id: name }], duration: 200, maxZoom: flow.getZoom() });
      },
    };
  }, [focus, nodes, flow]);
  // While something is dragged its lines only stretch to it; they are routed once it is dropped.
  const dragging = shown.some((node) => node.dragging);
  const [rest, setRest] = useState(shown);
  if (!dragging && rest !== shown) setRest(shown);
  const basis = dragging ? rest : shown;
  // What the router reads, where everything rests: the cards at their laid-out size (which the pins are placed
  // on), the frames as large as they are now (walls), the cards not where they were laid out.
  const resting = useMemo(() => {
    const { byId, at, follow } = following(nodes, basis);
    const here = nodes.filter((node) => byId.has(node.id));
    const { cards, frames, framesRound } = routingShapes(here, (node) => {
      const shownNode = byId.get(node.id)!;
      return isFrame(node)
        ? { id: node.id, ...at(node.id), width: shownNode.measured?.width ?? shownNode.width ?? node.width,
          height: shownNode.measured?.height ?? shownNode.height ?? node.height }
        : { id: node.id, ...at(node.id), width: node.width, height: node.height };
    });
    const moved = here.filter((node) => {
      const now = at(node.id);
      return !isFrame(node) && (Math.abs(now.x - node.x) > 0.5 || Math.abs(now.y - node.y) > 0.5);
    }).map((node) => node.id);
    const round = Object.fromEntries(here.map((node) => [node.id, framesRound(node.id)]));
    // Each line's route as laid out, and moved with what it joins.
    const laid = (lines: CanvasEdge[]): LaidRoute[] =>
      lines.filter((edge) => edge.route).map((edge) => ({ id: edge.id, laid: edge.route!, moved: edge.route!.map(follow), bundle: edge.bundle }));
    return { shapes: { cards, frames, moved, round }, laid };
  }, [nodes, basis]);
  // The lines always shown keep their routes whatever is pointed at; those shown only while a card is pointed at
  // are routed over them. Both only when what the router reads says something else (`useRoutes`).
  const always = useMemo(() => edges.filter((edge) => !edge.onRequest && !edge.whenPointed), [edges]);
  const under = useRoutes(useMemo(() => ({ ...resting.shapes, routes: resting.laid(always) }), [resting, always]));
  const over = useRoutes(useMemo(() => {
    const routes = resting.laid(edges.filter((edge) => (edge.onRequest || edge.whenPointed) && (edge.source === pointed || edge.target === pointed)));
    return { ...resting.shapes, routes, placed: routes.length ? [...under.routes.values()].map((wire) => wire.points) : [] };
  }, [resting, edges, pointed, under]));
  // Each line as last routed, its ends stretched to where they are now (what it joins is being dragged, or its
  // routes there are still being found); one not routed yet, as laid out, moved with what it joins.
  const wires = useMemo(() => {
    const now = following(nodes, shown).follow;
    const routed = new Map([under, over].flatMap(({ routes, of }) => of.routes.flatMap((route) => {
      const wire = routes.get(route.id);
      return wire ? [[route.id, { wire, from: route.moved }] as const] : [];
    })));
    const by = (pin: Point, was: Point) => ({ x: now(pin).x - was.x, y: now(pin).y - was.y });
    return new Map(visible.filter((edge) => edge.route).map((edge): [string, RoutedWire] => {
      const [route, known] = [edge.route!, routed.get(edge.id)];
      if (!known) return [edge.id, { points: route.map(now), pinched: false }];
      const points = stretched(known.wire.points, by(route[0]!, known.from[0]!), by(route.at(-1)!, known.from.at(-1)!));
      return [edge.id, points === known.wire.points ? known.wire : { ...known.wire, points }];
    }));
  }, [nodes, shown, under, over, visible]);
  // An edge drawn as before stays the same object, so that only those that changed are drawn again.
  const drawnEdges = useRef(new Map<string, { of: CanvasEdge; wire: RoutedWire | undefined; lit: boolean; faded: boolean; shared?: number; edge: Edge }>());
  const lines = useMemo(() => {
    const sharedOf = drawnBefore(visible, wires, (id) => (lit?.edges.has(id) ? "lit" : "not"));
    return visible.map((of) => {
      const [wire, isLit, faded] = [wires.get(of.id), lit?.edges.has(of.id) ?? false, lit !== null && !lit.edges.has(of.id)];
      const shared = sharedOf.get(of.id);
      const before = drawnEdges.current.get(of.id);
      if (before && before.of === of && before.wire === wire && before.lit === isLit && before.faded === faded && before.shared === shared) return before.edge;
      const edge = edgeOf(of, isLit, faded, wire, shared);
      drawnEdges.current.set(of.id, { of, wire, lit: isLit, faded, shared, edge });
      return edge;
    });
  }, [visible, lit, wires]);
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
    return Boolean(wanted) && !nodes.find((node) => node.id === consumer)?.checkpointImport && filler !== consumer && wiring.wiring.categories.get(filler) === wanted!.category;
  };
  const marked = useMemo(
    () => (lit || chosen ? shown.map((node) => node.type !== "box" ? node
      : node.id === chosen ? { ...node, style: CHOSEN, data: { ...node.data, chosen: true } }
        : lit?.nodes.has(node.id) ? { ...node, style: LIT } : node) : shown),
    [shown, lit, chosen],
  );
  // The drawing and a margin around it: the view, and what is dragged, stay in it.
  return (
    <Stack gap={4} h="100%">
      <Group gap="md"
        wrap="nowrap"
        justify="space-between"
        aria-label={settings ? "Session bar" : "Component bar"}
      >
        <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
          {bar}
        </Group>
        <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
          <Tooltip label="Reset layout">
            <ActionIcon size="sm" variant="subtle" aria-label="Reset layout" onClick={reset} disabled={Object.keys(moved).length === 0}>
              <ActionGlyph action="resetLayout" size={16} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>
      <div
        ref={canvasRef}
        style={{ flex: 1, minHeight: 420 }}
        aria-label={ariaLabel}
        role="figure"
        className="session-canvas"
      >
        <RunOrderContext.Provider value={runOrder}>
        <WiringContext.Provider value={wiring ?? null}>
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
          // Any handle of the target ends a connection (its side's source handle is drawn over its target one).
          connectionMode={ConnectionMode.Loose}
          isValidConnection={isValidConnection}
          connectOnClick={false}
          onConnect={(connection) => {
            if (!isValidConnection(connection)) return;
            const { filler, consumer, pin } = ends(connection);
            onWire?.(filler, consumer, pin!);
          }}
          deleteKeyCode={onRemove ? ["Delete", "Backspace"] : null}
          onNodesDelete={(deleted) => onRemove?.(deleted.map((node) => node.id))}
          fitView
          fitViewOptions={firstZoom.current?.node ? { nodes: [{ id: firstZoom.current.node }], maxZoom: NODE_ZOOM } : undefined}
          minZoom={0.1}
          proOptions={{ hideAttribution: true }}
        >
          {neon ? <Background variant={BackgroundVariant.Lines} gap={32} color="var(--neon-grid)" /> : <Background gap={24} />}
          <Controls showInteractive={false} />
          {settings && <Panel position="top-left">
            <Group gap={4} wrap="nowrap">
              <Tooltip label={["Session settings", ...(settings.problems ?? [])].join("\n")}
                events={{ hover: true, focus: true, touch: false }} multiline maw={320}>
                <ActionIcon variant="default" aria-label="Open Session settings"
                  style={settings.problems ? { borderColor: "var(--mantine-color-red-6)" } : undefined}
                  onClick={() => onOpen(settings)}>
                  <ActionGlyph action="settings" size={17} />
                </ActionIcon>
              </Tooltip>
              {(settings.problems || settings.changed > 0) && <Chips node={settings} />}
            </Group>
          </Panel>}
          <Panel position="top-right">
            <Stack gap={4} align="flex-end">
            <Group gap={4} wrap="nowrap">
              <Tooltip label="Legend" events={{ hover: true, focus: true, touch: false }}>
                <ActionIcon variant="default" aria-label={legend ? "Hide legend" : "Legend"} aria-expanded={legend}
                  onClick={() => setLegend((open) => !open)}>
                  <IconListDetails size={17} aria-hidden />
                </ActionIcon>
              </Tooltip>
              {issues && <IssueStatusIcon {...issues} />}
            </Group>
            {legend && (
              <Paper withBorder p={6} w={250} role="region" aria-label="Legend">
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
                    <Group gap={6} wrap="nowrap">
                      <svg width={28} height={8} aria-hidden style={{ flex: "none" }}>
                        <line x1={0} y1={4} x2={28} y2={4} stroke={NEEDS_COLOUR} strokeWidth={2.5} strokeDasharray={EXPECTED_DASHES} />
                      </svg>
                      <Text size="xs">expected from an import, not checked until its checkpoint is read</Text>
                    </Group>
                    {WIRE_LEGEND.map(([state, label]) => (
                      <Group key={state} gap={6} wrap="nowrap">
                        <svg width={28} height={8} aria-hidden style={{ flex: "none" }}>
                          <circle cx={14} cy={4} r={3} fill="var(--mantine-color-body)"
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
            {issues && <IssueList {...issues} />}
            </Stack>
          </Panel>
        </ReactFlow>
        </WiringContext.Provider>
        </RunOrderContext.Provider>
      </div>
      {keysOf && (
        <Modal opened onClose={() => setKeysOf(null)} title={`${keysOf.source} passes on to ${edges.filter((edge) => edge === keysOf || (keysOf.bundle && edge.bundle === keysOf.bundle)).map((edge) => edge.target).join(", ")}`}>
          <List size="sm" ff="monospace" aria-label="Keys passed on">
            {keysOf.keys!.map((key) => <List.Item key={key}>{key}</List.Item>)}
          </List>
        </Modal>
      )}
    </Stack>
  );
}
