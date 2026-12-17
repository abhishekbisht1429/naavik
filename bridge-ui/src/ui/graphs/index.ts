/** Graphs: everything the pages draw a graph (`GraphView`, as the bridge
 * serves one) with. A page gives the graph, a `GraphStyle` (how each kind
 * of node and relation looks, the ways dots are coloured and ringed) and a
 * side panel, and gets `NetworkGraph`: moving dots, lines and rings with
 * their controls, in one neon look. How it is drawn (the library, the
 * layout) is this module's own: nothing outside it imports a graph library. */

export { NetworkGraph, type NetworkGraphProps, type PanelActions } from "./NetworkGraph";
export type { Tone } from "./look";
export { around, firstReading, type Graph, type GraphEdge, type GraphNode, type GraphReading, type GraphStyle, type GroupStep,
  type KindStyle, type RelationStyle } from "./model";
export { GraphRenderersContext } from "./renderers/registry";
export { DEPTHS, GRAPH_SETTINGS_KEY } from "./settings";
export { type FakeGraphDrawing, fakeGraphRenderer } from "./renderers/fake";
