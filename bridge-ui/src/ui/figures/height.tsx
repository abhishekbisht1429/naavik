/** How tall figures are drawn, set from outside: every figure inside a `FigureHeight` is drawn that tall,
 * whatever height it would take; `drawnHeightIn` tells how tall the first one inside an element is drawn. */

import { createContext, type ReactNode, useContext } from "react";

const Height = createContext<number | null>(null);

/** Every figure inside is drawn `height` pixels tall (null: each as tall as it would be). */
export function FigureHeight({ height, children }: { height: number | null; children: ReactNode }) {
  return <Height.Provider value={height}>{children}</Height.Provider>;
}

/** How tall a figure that would be `own` pixels tall is drawn. */
export function useDrawnHeight(own: number): number {
  return useContext(Height) ?? own;
}

/** The attribute marking a figure's body, the height it is drawn at (or would be, where it cannot be) on it. */
export const DRAWING = "data-figure-drawing";

/** How tall the first figure inside `element` is drawn (null: there is none). */
export function drawnHeightIn(element: HTMLElement): number | null {
  const height = Number.parseFloat(element.querySelector(`[${DRAWING}]`)?.getAttribute(DRAWING) ?? "");
  return Number.isFinite(height) ? height : null;
}
