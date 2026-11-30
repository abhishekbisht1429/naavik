/** The session canvas drawn (React Flow): the nodes and edges
 * `canvasLayout` placed, each node draggable (where it was moved to is kept
 * per session in this browser; **Reset layout** forgets it). Its own
 * chunk, loaded with the session page. */

import "@xyflow/react/dist/style.css";

import { Badge, Button, Group, Paper, Stack, Switch, Text, UnstyledButton } from "@mantine/core";
import {
  Background,
  Controls,
  type Edge,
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
import { useCallback, useEffect, useMemo, useState } from "react";

import { type CanvasEdge, type CanvasNode, type EdgeKind, FOOT, type Side } from "./canvas";

type Data = { node: CanvasNode; onOpen: (node: CanvasNode) => void };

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

const LEGEND: [EdgeKind, string][] = [
  ["order", "runs next"],
  ["reads", "reads a key from"],
  ["requires", "needs"],
  ["wraps", "wraps"],
];

/** A handle on every side, to and from (an edge picks its sides). */
function Handles() {
  return (
    <>
      {Object.entries(SIDES).map(([side, position]) => (
        <span key={side}>
          <Handle id={`t-${side}`} type="target" position={position} style={{ opacity: 0 }} />
          <Handle id={`s-${side}`} type="source" position={position} style={{ opacity: 0 }} />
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
  return (
    <>
      <Handles />
      <UnstyledButton
        aria-label={`Open ${node.label}`}
        title={node.component && node.component !== node.label ? `${node.label} (${node.component})` : node.label}
        onClick={() => onOpen(node)}
        w={node.width}
        h={node.height}
        px="xs"
        py={6}
        style={{
          background: FILL[node.kind],
          border: "1px solid var(--mantine-color-default-border)",
          borderRadius: "var(--mantine-radius-sm)",
        }}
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
    </>
  );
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
        border: "2px solid var(--mantine-color-grape-5)",
        borderRadius: "var(--mantine-radius-md)",
        position: "relative",
      }}
    >
      <Handles />
      <Group gap={6} px={8} py={4} wrap="nowrap">
        <UnstyledButton aria-label={`Open ${node.label}`} onClick={() => onOpen(node)}>
          <Text size="xs" fw={700} c="grape">
            {node.label} · before
          </Text>
        </UnstyledButton>
        <Chips node={node} />
      </Group>
      <Text size="xs" c="grape" fw={600} px={8} style={{ position: "absolute", bottom: 0, height: FOOT, lineHeight: `${FOOT}px` }}>
        {node.label} · after
      </Text>
    </div>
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

function edgeOf(edge: CanvasEdge): Edge {
  const colour = EDGE_COLOURS[edge.kind];
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: `s-${edge.from}`,
    targetHandle: `t-${edge.to}`,
    type: "smoothstep",
    zIndex: 1000,
    label: edge.label,
    labelShowBg: true,
    labelBgPadding: [4, 2],
    labelBgStyle: { fill: "var(--mantine-color-body)" },
    labelStyle: { fill: colour, fontSize: 11, fontWeight: 600 },
    markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 18, height: 18 },
    style: {
      stroke: colour,
      strokeWidth: edge.kind === "order" ? 2.5 : 2,
      strokeDasharray: edge.kind === "reads" ? "6 4" : edge.kind === "wraps" ? "2 4" : undefined,
    },
  };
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
 * where they were moved to. */
function drawn(nodes: CanvasNode[], moved: Moved, onOpen: (node: CanvasNode) => void): Node<Data>[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return nodes.map((node) => {
    const parent = node.parent ? byId.get(node.parent) : undefined;
    const area = node.kind === "tier" || node.kind === "panel" || typeOf(node) === "frame";
    return {
      id: node.id,
      type: typeOf(node),
      parentId: parent?.id,
      position: moved[node.id] ?? { x: node.x - (parent?.x ?? 0), y: node.y - (parent?.y ?? 0) },
      data: { node, onOpen },
      width: node.width,
      height: node.height,
      connectable: false,
      zIndex: area ? 0 : 10,
    };
  });
}

export default function SessionCanvas({
  session,
  nodes,
  edges,
  onOpen,
}: {
  /** The session file: where its nodes were moved to is kept by it. */
  session: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  onOpen: (node: CanvasNode) => void;
}) {
  const [needs, setNeeds] = useState(false);
  const [moved, setMoved] = useState<Moved>(() => readMoved(session));
  const [shown, setShown, onNodesChange] = useNodesState(drawn(nodes, moved, onOpen));
  useEffect(() => setShown(drawn(nodes, moved, onOpen)), [nodes, moved, onOpen, setShown]);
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
  const lines = useMemo(() => edges.filter((edge) => needs || !edge.onRequest).map(edgeOf), [edges, needs]);
  return (
    <Stack gap="xs" h="100%">
      <Group gap="md">
        <Switch size="xs" label="Show what each step needs" checked={needs} onChange={(event) => setNeeds(event.currentTarget.checked)} />
        <Button size="compact-xs" variant="subtle" onClick={reset} disabled={Object.keys(moved).length === 0}>
          Reset layout
        </Button>
      </Group>
      <div style={{ flex: 1, minHeight: 420 }} aria-label="Session canvas" role="figure">
        <ReactFlow
          nodes={shown}
          edges={lines}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onInit={setFlow}
          nodesConnectable={false}
          fitView
          minZoom={0.2}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} />
          <Controls showInteractive={false} />
          <Panel position="bottom-right">
            <Paper withBorder p={6} aria-label="Legend">
              <Stack gap={2}>
                {LEGEND.map(([kind, label]) => (
                  <Group key={kind} gap={6} wrap="nowrap">
                    <svg width={28} height={8} aria-hidden>
                      <line x1={0} y1={4} x2={28} y2={4} stroke={EDGE_COLOURS[kind]} strokeWidth={2.5}
                        strokeDasharray={kind === "reads" ? "6 4" : kind === "wraps" ? "2 4" : undefined} />
                    </svg>
                    <Text size="xs">{label}</Text>
                  </Group>
                ))}
              </Stack>
            </Paper>
          </Panel>
        </ReactFlow>
      </div>
    </Stack>
  );
}
