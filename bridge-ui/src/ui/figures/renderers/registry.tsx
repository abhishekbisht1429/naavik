/** Which renderer draws what: one place that names the adapters, each
 * loaded only when a figure first needs it. A test gives its own
 * (`RenderersContext`), so figures are tested without a library. */

import { createContext, useContext, useEffect, useState } from "react";

import type { Renderer2D, Renderer3D } from "./renderer";

export interface Renderers {
  /** The renderer of 2-D scenes. */
  load2D: () => Promise<Renderer2D>;
  /** The renderer of 3-D drawings (a grid as a surface). */
  load3D: () => Promise<Renderer3D>;
}

/** Every adapter, by the library it wraps: the first of each is the one figures draw with; the
 * conformance suite runs on all of them. */
export const ADAPTERS_2D: Record<string, () => Promise<Renderer2D>> = {
  echarts: () => import("./echarts2d").then((loaded) => loaded.echarts2d),
};

export const ADAPTERS_3D: Record<string, () => Promise<Renderer3D>> = {
  three: () => import("./three3d").then((loaded) => loaded.three3d),
};

export const DEFAULT_RENDERERS: Renderers = {
  load2D: Object.values(ADAPTERS_2D)[0]!,
  load3D: Object.values(ADAPTERS_3D)[0]!,
};

export const RenderersContext = createContext<Renderers>(DEFAULT_RENDERERS);

/** What `load` gives, once loaded and while `wanted` (null until then). */
function useLoaded<Loaded>(load: () => Promise<Loaded>, wanted: boolean): Loaded | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    void load().then((renderer) => current && setLoaded(() => renderer));
    return () => { current = false; };
  }, [load, wanted]);
  return wanted ? loaded : null;
}

/** The 2-D renderer once loaded (null until then). */
export function useRenderer2D(): Renderer2D | null {
  return useLoaded(useContext(RenderersContext).load2D, true);
}

/** The 3-D renderer once loaded, loaded only once `wanted` (null until then). */
export function useRenderer3D(wanted: boolean): Renderer3D | null {
  return useLoaded(useContext(RenderersContext).load3D, wanted);
}
