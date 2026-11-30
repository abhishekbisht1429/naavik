/** The session canvas drawn (React Flow): the nodes and edges
 * `canvasLayout` placed. Its own chunk, loaded with the session page. */

import "@xyflow/react/dist/style.css";

import { Badge, Group, Stack, Switch, Text, UnstyledButton } from "@mantine/core";
import { Background, Controls, type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow } from "@xyflow/react";
import { useMemo, useState } from "react";

import type { CanvasEdge, CanvasNode } from "./canvas";

type BoxData = { node: CanvasNode; onOpen: (node: CanvasNode) => void };

const COLOURS: Record<CanvasNode["kind"], string> = {
  step: "var(--mantine-color-blue-light)",
  hook: "var(--mantine-color-grape-light)",
  resource: "var(--mantine-color-teal-light)",
  settings: "var(--mantine-color-gray-light)",
  group: "transparent",
};

function Box({ data }: NodeProps<Node<BoxData>>) {
  const { node, onOpen } = data;
  if (node.kind === "group") {
    return (
      <Text size="xs" fw={700} c="dimmed" tt="uppercase">
        {node.label}
      </Text>
    );
  }
  return (
    <>
      <Handle type="target" position={node.kind === "step" ? Position.Left : Position.Top} />
      <UnstyledButton
        aria-label={`Open ${node.label}`}
        onClick={() => onOpen(node)}
        w={190}
        px="xs"
        py={6}
        style={{
          background: COLOURS[node.kind],
          border: "1px solid var(--mantine-color-default-border)",
          borderRadius: "var(--mantine-radius-sm)",
        }}
      >
        <Stack gap={2}>
          <Text size="sm" fw={600} truncate>
            {node.label}
          </Text>
          {node.component && node.component !== node.label && (
            <Text size="xs" c="dimmed" ff="monospace" truncate>
              {node.component}
            </Text>
          )}
          <Group gap={4}>
            {node.sharedWith !== undefined && node.sharedWith > 0 && (
              <Badge size="xs" variant="light" color="grape">
                shared with {node.sharedWith}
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
        </Stack>
      </UnstyledButton>
      <Handle type="source" position={node.kind === "step" ? Position.Right : Position.Bottom} />
    </>
  );
}

const NODE_TYPES = { box: Box };

function edgeStyle(edge: CanvasEdge): Partial<Edge> {
  switch (edge.kind) {
    case "order":
      return { markerEnd: { type: MarkerType.ArrowClosed }, style: { strokeWidth: 2 } };
    case "reads":
      return { markerEnd: { type: MarkerType.Arrow }, style: { strokeDasharray: "4 3" }, label: edge.label };
    case "wraps":
      return { style: { strokeDasharray: "1 3" } };
    default:
      return { style: { opacity: 0.35 } };
  }
}

export default function SessionCanvas({
  nodes,
  edges,
  onOpen,
}: {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  onOpen: (node: CanvasNode) => void;
}) {
  const [requirements, setRequirements] = useState(false);
  const drawn = useMemo(
    () =>
      nodes.map<Node<BoxData>>((node) => ({
        id: node.id,
        type: "box",
        position: { x: node.x, y: node.y },
        data: { node, onOpen },
        draggable: false,
        selectable: node.kind !== "group",
        connectable: false,
      })),
    [nodes, onOpen],
  );
  const lines = useMemo(
    () =>
      edges
        .filter((edge) => requirements || (edge.kind !== "requires" && edge.kind !== "companion"))
        .map<Edge>((edge) => ({ id: edge.id, source: edge.source, target: edge.target, ...edgeStyle(edge) })),
    [edges, requirements],
  );
  return (
    <Stack gap="xs" h="100%">
      <Switch size="xs" label="Show what each needs" checked={requirements} onChange={(event) => setRequirements(event.currentTarget.checked)} />
      <div style={{ flex: 1, minHeight: 360 }} aria-label="Session canvas" role="figure">
        <ReactFlow nodes={drawn} edges={lines} nodeTypes={NODE_TYPES} fitView nodesConnectable={false} proOptions={{ hideAttribution: true }}>
          <Background gap={24} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </Stack>
  );
}
