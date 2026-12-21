/** A graph renderer for tests: draws nothing, remembers every scene and
 * view command, and lets a test play the reader (hover, click and
 * double-click a dot). It keeps the contract as the conformance suite
 * checks it of a real one: a dot drawn before stays where it was. Graphs
 * are tested with it, never with a library. */

import type { GraphScene } from "../scene";
import type { DotAt, DrawingStart, GraphDrawing, GraphRenderer, RingAt } from "./renderer";

export interface FakeGraphDrawing {
  /** Every scene drawn, oldest first. */
  scenes: GraphScene[];
  /** Every view command, as `zoomBy 2`, `focus file:a.yaml [file:b.yaml]` (`at its zoom` after it), `reset`,
   * `setForces {"repel":120,...}`, `relayout`. */
  commands: string[];
  /** How it was started. */
  start: DrawingStart;
  disposed: boolean;
  /** As if the reader hovered over the dot `id` (null: left it). */
  hover: (id: string | null) => void;
  /** As if the reader clicked the dot `id` (null: the empty drawing), with Cmd or Ctrl held when `apart`. */
  select: (id: string | null, apart?: boolean) => void;
  /** As if the reader double-clicked the dot `id`. */
  open: (id: string) => void;
  /** As if the reader, with tiers, dropped a dot or a ring at `turn` round its circle. */
  keep: (what: { dot: string } | { ring: string }, turn: number) => void;
}

/** A renderer that draws nothing (`available` false: as a browser without a canvas), and its drawings in the order
 * they were mounted. */
export function fakeGraphRenderer(available = true): { load: () => Promise<GraphRenderer>; drawings: FakeGraphDrawing[] } {
  const drawings: FakeGraphDrawing[] = [];
  const renderer: GraphRenderer = {
    name: "fake",
    available: () => available,
    mount: (_element, start = {}): GraphDrawing => {
      const listeners = { hover: new Set<(id: string | null) => void>(), select: new Set<(id: string | null, apart: boolean) => void>(),
        open: new Set<(id: string) => void>(), keep: new Set<(what: { dot: string } | { ring: string }, turn: number) => void>() };
      const places = new Map<string, DotAt>();
      let shown = new Set<string>();
      let ringsShown = new Set<string>();
      const fake: FakeGraphDrawing = {
        scenes: [], commands: [], disposed: false, start,
        hover: (id) => { for (const listener of listeners.hover) listener(id); },
        select: (id, apart = false) => { for (const listener of listeners.select) listener(id, apart); },
        open: (id) => { for (const listener of listeners.open) listener(id); },
        keep: (what, turn) => { for (const listener of listeners.keep) listener(what, turn); },
      };
      drawings.push(fake);
      const on = <L>(set: Set<L>) => (listener: L) => { set.add(listener); return () => { set.delete(listener); }; };
      return {
        draw: (scene) => {
          fake.scenes.push(scene);
          shown = new Set(scene.dots.map((dot) => dot.id));
          ringsShown = new Set(scene.rings.map((ring) => ring.id));
          for (const dot of scene.dots) if (!places.has(dot.id)) places.set(dot.id, { left: 10 * places.size, top: 10 * places.size });
        },
        view: {
          zoomBy: (factor) => { fake.commands.push(`zoomBy ${factor}`); },
          focus: (id, near, keepZoom) => { fake.commands.push(`focus ${id} [${near.join(", ")}]${keepZoom ? " at its zoom" : ""}`); },
          reset: () => { fake.commands.push("reset"); },
          setForces: (forces) => { fake.commands.push(`setForces ${JSON.stringify(forces)}`); },
          relayout: () => { fake.commands.push("relayout"); },
        },
        whereIs: (id) => (shown.has(id) ? places.get(id) ?? null : null),
        places: () => new Map([...places].map(([id, at]) => [id, { x: at.left, y: at.top }])),
        whereIsRing: (id): RingAt | null => (ringsShown.has(id) ? { left: 0, top: 0, radius: 100 } : null),
        namesWritten: () => [],                       // it writes nothing
        linesDrawn: () => [],                         // nor draws
        onHover: on(listeners.hover),
        onSelect: on(listeners.select),
        onOpen: on(listeners.open),
        onKeep: on(listeners.keep),
        resize: () => {},
        dispose: () => { fake.disposed = true; },
      };
    },
  };
  return { load: async () => renderer, drawings };
}
