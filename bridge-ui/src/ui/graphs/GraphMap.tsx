/** A graph as a small map: the dot of the page the reader is at in the
 * middle, the dots joined to it round it, those they have been at glowing;
 * the whole graph is there, to zoom and pan to. A click on a dot goes to it,
 * at the zoom there is; the middle button goes back to the first view, and
 * the states light their dots (the rest dimmed, or hidden). What the reader does to it is its own: opened
 * again it starts anew, its dots where they were (`places`). */

import { ActionIcon, Alert, Group, Tooltip } from "@mantine/core";
import { IconCurrentLocation, IconZoomIn, IconZoomOut } from "@tabler/icons-react";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";

import { Drawing } from "./Drawing";
import { drawnGraph, firstReading, type Graph, type GraphNode, type GraphStyle } from "./model";
import { StateFilter } from "./Pills";
import type { GraphDrawingView, Places } from "./renderers/renderer";

const NONE: string[] = [];

export interface GraphMapProps {
  graph: Graph;
  style: GraphStyle;
  label: string;
  /** The dot, or the ring, of the page the reader is at; null: of none (the whole graph is in sight). */
  here: string | null;
  /** The dots of the pages they have been at. */
  visited: string[];
  /** Where its dots are, kept by its caller from one opening to the next. */
  places: RefObject<Places | null>;
  /** Called when a dot is clicked, `apart` with Cmd or Ctrl held. */
  onOpen: (node: GraphNode, apart: boolean) => void;
  /** Buttons beside its own. */
  actions?: ReactNode;
  /** The groups of states it hides (as another graph's View chose: `useHiddenStates`). */
  hiddenStates?: string[];
}

export function GraphMap({ graph, style, label, here, visited, places, onOpen, actions, hiddenStates = NONE }: GraphMapProps) {
  const [states, setStates] = useState<string[]>([]);
  const view = useRef<GraphDrawingView | null>(null);
  const drawing = useMemo(() => {
    try {
      return { drawn: drawnGraph(graph, style, { ...firstReading(style), states, hiddenStates, here, visited }), refused: null };
    } catch (error) {
      return { drawn: null, refused: error instanceof Error ? error.message : String(error) };
    }
  }, [graph, style, states, hiddenStates, here, visited]);
  const lines = drawing.drawn?.scene.lines;
  const near = useMemo(() => (lines ?? []).flatMap((line) =>
    (line.source === here ? [line.target] : line.target === here ? [line.source] : [])), [lines, here]);

  /** The first view: here in the middle, what is joined to it round it. */
  const focus = () => { if (here === null) view.current?.reset(); else view.current?.focus(here, near); };
  const lookedAt = useRef(here);
  useEffect(() => {
    if (here === lookedAt.current) return;
    // Gone to: at the zoom there is, unless that was the whole graph's.
    if (here !== null) view.current?.focus(here, near, lookedAt.current !== null);
    lookedAt.current = here;
  }, [here, near]);

  if (drawing.refused !== null) return <Alert color="red" title="This graph cannot be drawn" role="alert">{drawing.refused}</Alert>;
  const { drawn } = drawing;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, height: "100%" }}>
      <StateFilter states={drawn.states} hidden={hiddenStates} small onChange={setStates} />
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        <Drawing scene={drawn.scene} height="100%" label={label} view={view} start={{ settled: true, ...(places.current ? { places: places.current } : {}) }}
          onDrawn={focus} onLeft={(left) => { places.current = left; }}
          onSelect={(id, apart) => { const node = graph.nodes.find((each) => each.id === id); if (node) onOpen(node, apart); }} />
        <Group gap={2} wrap="nowrap" style={{ position: "absolute", top: 4, right: 4 }}>
          <Control label="Zoom in" icon={<IconZoomIn size={15} />} onClick={() => view.current?.zoomBy(1.4)} />
          <Control label="Zoom out" icon={<IconZoomOut size={15} />} onClick={() => view.current?.zoomBy(1 / 1.4)} />
          <Control label="This page in the middle" icon={<IconCurrentLocation size={15} />} onClick={focus} />
          {actions}
        </Group>
      </div>
    </div>
  );
}

function Control({ label, icon, onClick }: { label: string; icon: ReactNode; onClick: () => void }) {
  return (
    <Tooltip label={label}>
      <ActionIcon size="sm" variant="subtle" c="gray.3" aria-label={label} onClick={onClick}>{icon}</ActionIcon>
    </Tooltip>
  );
}
