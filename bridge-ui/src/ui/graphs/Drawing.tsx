/** A graph's scene drawn into the page by the graph renderer: mounted once,
 * drawn again for each new scene, and left as it was. It knows the renderer's
 * contract (`renderers/renderer.ts`), never the library. */

import { Text } from "@mantine/core";
import { type RefObject, useEffect, useRef } from "react";

import { NEON_LOOK } from "./look";
import { useGraphRenderer } from "./renderers/registry";
import type { DrawingStart, GraphDrawing, GraphDrawingView, Places } from "./renderers/renderer";
import type { Forces, GraphLayout, GraphScene } from "./scene";

export function Drawing({ scene, layout = "plane", height, label, view, start, onDrawn, onLeft, onSelect, onOpen }: {
  scene: GraphScene;
  /** How it is laid out: which renderer draws it. */
  layout?: GraphLayout;
  height: number | string;
  label: string;
  view: RefObject<GraphDrawingView | null>;
  /** How it starts (read once, as it is mounted). */
  start?: DrawingStart;
  /** Called once its first scene is drawn. */
  onDrawn?: () => void;
  /** Called with where its dots were, as it is left. */
  onLeft?: (places: Places) => void;
  /** Called when a dot is clicked (null: none), `apart` with Cmd or Ctrl held. */
  onSelect: (id: string | null, apart: boolean) => void;
  /** Called when a dot is double-clicked. */
  onOpen?: (id: string) => void;
}) {
  const renderer = useGraphRenderer(layout);
  const element = useRef<HTMLDivElement>(null);
  const drawing = useRef<GraphDrawing | null>(null);
  const shown = useRef(scene);
  shown.current = scene;
  const told = useRef({ start, onDrawn, onLeft, onSelect, onOpen });
  told.current = { start, onDrawn, onLeft, onSelect, onOpen };
  const drawable = renderer !== null && renderer.available();
  const forces = useRef(scene.forces);

  useEffect(() => {
    if (!renderer || !drawable || !element.current) return;
    const drawn = renderer.mount(element.current, told.current.start);
    drawing.current = drawn;
    view.current = drawn.view;
    forces.current = shown.current.forces;
    const left = [drawn.onSelect((id, apart) => told.current.onSelect(id, apart)), drawn.onOpen((id) => told.current.onOpen?.(id))];
    drawn.draw(shown.current);
    told.current.onDrawn?.();
    const resized = new ResizeObserver(() => drawn.resize());
    resized.observe(element.current);
    return () => {
      resized.disconnect();
      for (const leave of left) leave();
      told.current.onLeft?.(drawn.places());
      drawn.dispose();
      drawing.current = null;
      view.current = null;
    };
  }, [renderer, drawable, view]);

  useEffect(() => {
    if (!drawing.current) return;
    // New forces settle the dots from where they are; anything else is drawn as a new scene.
    if (!sameForces(scene.forces, forces.current)) {
      forces.current = scene.forces;
      drawing.current.view.setForces(scene.forces);
    }
    drawing.current.draw(scene);
  }, [scene]);

  if (renderer !== null && !drawable) return <Text size="sm" c="dimmed">This browser cannot draw the graph: see it as a List.</Text>;
  return (
    <div ref={element} role="img" aria-label={label}
      style={{ height, width: "100%", background: NEON_LOOK.background, borderRadius: "var(--mantine-radius-md)", overflow: "hidden" }} />
  );
}

/** Whether two forces are the same in every value (each read of the settings makes new ones). */
function sameForces(one: Forces, other: Forces): boolean {
  return (Object.keys(one) as (keyof Forces)[]).every((key) => one[key] === other[key]);
}
