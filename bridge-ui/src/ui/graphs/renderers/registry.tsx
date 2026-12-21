/** Which renderer draws graphs: the one place naming the adapters, each
 * loaded only when a graph is first drawn. A test gives its own
 * (`GraphRenderersContext`, `fake.ts`), so graphs are tested without a library. */

import { createContext, useContext, useEffect, useState } from "react";

import type { GraphLayout } from "../scene";
import type { GraphRenderer } from "./renderer";

/** Every adapter, by the library it wraps: the first is the one graphs are drawn with; the conformance suite
 * runs on all of them. */
export const GRAPH_ADAPTERS: Record<string, () => Promise<GraphRenderer>> = {
  d3: () => import("./d3Force").then((loaded) => loaded.d3Force),
};

/** The Disk layout's adapter (`poincareDisk.ts`): it keeps laws of its own (`e2e/graphs-disk.spec.ts`), not the plane's. */
export const DISK_ADAPTER = () => import("./poincareDisk").then((loaded) => loaded.poincareDisk);

/** The renderer drawing a layout: the disk's, or the first adapter's. */
export const rendererFor = (layout: GraphLayout): Promise<GraphRenderer> =>
  (layout === "disk" ? DISK_ADAPTER() : Object.values(GRAPH_ADAPTERS)[0]!());

export const GraphRenderersContext = createContext<(layout: GraphLayout) => Promise<GraphRenderer>>(rendererFor);

/** The graph renderer of `layout` once loaded (null until then). */
export function useGraphRenderer(layout: GraphLayout = "plane"): GraphRenderer | null {
  const load = useContext(GraphRenderersContext);
  const [loaded, setLoaded] = useState<GraphRenderer | null>(null);
  useEffect(() => {
    let current = true;
    void load(layout).then((renderer) => current && setLoaded(() => renderer));
    return () => { current = false; };
  }, [load, layout]);
  return loaded;
}
