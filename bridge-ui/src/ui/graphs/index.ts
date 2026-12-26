/** Graphs: everything the pages draw a graph (`GraphView`, as the bridge
 * serves one) with. A page gives the graph, a `GraphStyle` (how each kind
 * of node and relation looks, the ways dots are coloured and ringed) and a
 * side panel, and gets `NetworkGraph`: moving dots, lines and rings with
 * their controls, in one neon look; or `GraphMap`, the same graph small, about
 * the page the reader is at. How it is drawn (the library, the
 * layout) is this module's own: nothing outside it imports a graph library. */

export { NetworkGraph, type NetworkGraphProps, type PanelActions } from "./NetworkGraph";
export { GraphMap, type GraphMapProps } from "./GraphMap";
export { type Tone, TONE_COLOURS } from "./look";
export { lessMotion, PULSE_KEYFRAMES, PULSE_MS } from "./renderers/neon";
export { type Box as NameBox, type Line as NameLine, type NameAsked, type Taken as NameTaken, placeNames, placesRound } from "./names";
export { type Pill, Pills } from "./Pills";
export type { Places } from "./renderers/renderer";
export { around, drawnGraph, firstReading, type Graph, type GraphEdge, type GraphNode, type GraphReading, type GraphStyle, type GroupStep,
  type KindStyle, type LineKind, type RelationStyle } from "./model";
export { GraphRenderersContext } from "./renderers/registry";
export { DEPTHS, GRAPH_SETTINGS_KEY, useHiddenStates } from "./settings";
export { type FakeGraphDrawing, fakeGraphRenderer } from "./renderers/fake";
