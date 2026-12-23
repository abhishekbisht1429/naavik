/** Zooming into an SVG drawing and moving about it (d3-zoom): Ctrl or ⌘ and the wheel, or a pinch, zooms at the
 * pointer (a plain wheel still scrolls the page, and says how to zoom); a drag moves it; a double-click, or "fit",
 * shows the whole again. Never smaller than the whole, nor moved past its edges. What may not start a move (a
 * handle, a heading dragged) is marked `data-no-pan`. */

import { ActionIcon, Group, Tooltip } from "@mantine/core";
import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";

/** How long the hint stays after a plain wheel (ms). */
const HINT_MS = 1400;

export interface SvgZoom {
  /** Give it to the `<svg>`. */
  ref: (svg: SVGSVGElement | null) => void;
  /** For the `<g>` that holds what zooms. */
  transform: string;
  zoomed: boolean;
  scale: number;
  fit: () => void;
  zoomBy: (factor: number) => void;
  /** A point on the page in the drawing's own coordinates. */
  local: (clientX: number, clientY: number) => { x: number; y: number };
  /** A plain wheel just went over it: say how to zoom. */
  hinted: boolean;
}

export function useSvgZoom(width: number, height: number, most = 6): SvgZoom {
  const [svg, setSvg] = useState<SVGSVGElement | null>(null);
  const [view, setView] = useState<ZoomTransform>(zoomIdentity);
  const [hinted, setHinted] = useState(false);
  const behaviour = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);

  useEffect(() => {
    if (!svg) return;
    const zoomer = zoom<SVGSVGElement, unknown>()
      .scaleExtent([1, most]).extent([[0, 0], [width, height]]).translateExtent([[0, 0], [width, height]])
      .clickDistance(4)
      .filter((event: Event) => {
        if (event.type === "wheel") return (event as WheelEvent).ctrlKey || (event as WheelEvent).metaKey;
        const target = event.target as Element | null;
        return !(event as MouseEvent).button && !(event as MouseEvent).ctrlKey && !target?.closest?.("[data-no-pan]");
      })
      // A wheel's notch and a pinch's many small steps alike: neither too fast nor too slow.
      .wheelDelta((event: WheelEvent) => {
        const delta = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode ? 500 : 1);
        return -Math.sign(delta) * Math.min(Math.abs(delta), 50) * 0.01;
      })
      .on("zoom", (event: { transform: ZoomTransform }) => setView(event.transform));
    behaviour.current = zoomer;
    const drawing = select(svg);
    drawing.call(zoomer).on("dblclick.zoom", null);
    // Fitted again when what it draws changes size.
    drawing.call(zoomer.transform, zoomIdentity);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      setHinted(true);
      clearTimeout(timer);
      timer = setTimeout(() => setHinted(false), HINT_MS);
    };
    const onDouble = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.("[data-no-pan], [role='button']")) return;
      drawing.call(zoomer.transform, zoomIdentity);
    };
    svg.addEventListener("wheel", onWheel, { passive: true });
    svg.addEventListener("dblclick", onDouble);
    return () => {
      clearTimeout(timer);
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("dblclick", onDouble);
      drawing.on(".zoom", null);
      behaviour.current = null;
    };
  }, [svg, width, height, most]);

  const fit = useCallback(() => {
    if (svg && behaviour.current) select(svg).call(behaviour.current.transform, zoomIdentity);
  }, [svg]);
  const zoomBy = useCallback((factor: number) => {
    if (svg && behaviour.current) select(svg).call(behaviour.current.scaleBy, factor);
  }, [svg]);
  const local = useCallback((clientX: number, clientY: number) => {
    const box = svg?.getBoundingClientRect();
    const [x, y] = view.invert([clientX - (box?.left ?? 0), clientY - (box?.top ?? 0)]);
    return { x, y };
  }, [svg, view]);

  return { ref: setSvg, transform: view.toString(), zoomed: view.k > 1.001, scale: view.k, fit, zoomBy, local, hinted };
}

/** Zoom in, out, and the whole again; and the hint a plain wheel brings. Placed by `style` over the drawing. */
export function ZoomButtons({ zoom: zoomed, style, label }: { zoom: SvgZoom; style: CSSProperties; label: string }) {
  return (
    <div style={{ position: "absolute", ...style }} className="svg-zoom">
      <Group gap={4} wrap="nowrap" role="group" aria-label={`Zoom ${label}`}>
        <Tooltip label="Zoom in (or Ctrl/⌘ and the wheel, or pinch)" withinPortal={false}>
          <ActionIcon size="sm" variant="default" aria-label="Zoom in" onClick={() => zoomed.zoomBy(1.5)}>+</ActionIcon>
        </Tooltip>
        <ActionIcon size="sm" variant="default" aria-label="Zoom out" disabled={!zoomed.zoomed} onClick={() => zoomed.zoomBy(1 / 1.5)}>−</ActionIcon>
        <ActionIcon size="sm" variant="default" aria-label="Fit the whole" disabled={!zoomed.zoomed} onClick={zoomed.fit}
          title="The whole again (or double-click)" style={{ width: "auto", padding: "0 6px", fontSize: 11 }}>fit</ActionIcon>
      </Group>
      {/* Under the buttons, from the side they are placed by, not moving them. */}
      {zoomed.hinted && (
        <div role="status" style={{ position: "absolute", top: "calc(100% + 4px)", ...(style.left !== undefined ? { left: 0 } : { right: 0 }),
          whiteSpace: "nowrap", fontSize: 11, padding: "2px 6px", borderRadius: 4, background: "rgba(5, 6, 11, 0.9)",
          color: "#c8d3f5", border: "1px solid rgba(92, 225, 255, 0.35)" }}>
          Ctrl/⌘ and scroll, or pinch, to zoom · drag to move
        </div>
      )}
    </div>
  );
}
