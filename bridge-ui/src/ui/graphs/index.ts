/** Graphs: everything the pages draw a graph (`GraphView`, as the bridge
 * serves one) with. A page gives the graph, a `GraphStyle` (how each kind
 * of node and relation looks, the ways dots are coloured) and a side panel,
 * and gets `NetworkGraph`: moving dots and lines with their controls. How
 * it is drawn (the library, the layout) is this module's own: nothing
 * outside it imports a graph library. */

export { DEPTHS, NetworkGraph, type NetworkGraphProps, type PanelActions } from "./NetworkGraph";
export { around, firstReading, type Graph, type GraphEdge, type GraphNode, type GraphReading, type GraphStyle, type KindStyle,
  type RelationStyle, WRONG } from "./model";
export { GraphRenderersContext } from "./renderers/registry";
export { type FakeGraphDrawing, fakeGraphRenderer } from "./renderers/fake";
