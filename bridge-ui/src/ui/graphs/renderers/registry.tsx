/** Which renderer draws graphs: the one place naming the adapters, each
 * loaded only when a graph is first drawn. A test gives its own
 * (`GraphRenderersContext`, `fake.ts`), so graphs are tested without a library. */

import { createContext, useContext, useEffect, useState } from "react";

import type { GraphRenderer } from "./renderer";

/** Every adapter, by the library it wraps: the first is the one graphs are drawn with; the conformance suite
 * runs on all of them. */
export const GRAPH_ADAPTERS: Record<string, () => Promise<GraphRenderer>> = {
  echarts: () => import("./echartsForce").then((loaded) => loaded.echartsForce),
};

export const GraphRenderersContext = createContext<() => Promise<GraphRenderer>>(Object.values(GRAPH_ADAPTERS)[0]!);

/** The graph renderer once loaded (null until then). */
export function useGraphRenderer(): GraphRenderer | null {
  const load = useContext(GraphRenderersContext);
  const [loaded, setLoaded] = useState<GraphRenderer | null>(null);
  useEffect(() => {
    let current = true;
    void load().then((renderer) => current && setLoaded(() => renderer));
    return () => { current = false; };
  }, [load]);
  return loaded;
}
