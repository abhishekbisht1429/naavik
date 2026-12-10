/** Which renderer draws what: one place that names the adapters, each
 * loaded only when a figure first needs it. A test gives its own
 * (`RenderersContext`), so figures are tested without a library. */

import { createContext, useContext, useEffect, useState } from "react";

import type { Renderer2D } from "./renderer";

export interface Renderers {
  /** The renderer of 2-D scenes. */
  load2D: () => Promise<Renderer2D>;
}

export const DEFAULT_RENDERERS: Renderers = {
  load2D: () => import("./echarts2d").then((loaded) => loaded.echarts2d),
};

export const RenderersContext = createContext<Renderers>(DEFAULT_RENDERERS);

/** The 2-D renderer once loaded (null until then). */
export function useRenderer2D(): Renderer2D | null {
  const { load2D } = useContext(RenderersContext);
  const [loaded, setLoaded] = useState<Renderer2D | null>(null);
  useEffect(() => {
    let current = true;
    void load2D().then((renderer) => current && setLoaded(renderer));
    return () => { current = false; };
  }, [load2D]);
  return loaded;
}
