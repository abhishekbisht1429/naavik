/** Figures: everything the pages draw recorded data with.
 *
 * A page gives a presentation (`naavik.presentation`, as the bridge serves
 * it) and gets a figure with its controls: zoom, pan, select-to-zoom,
 * reset, a read-out under the pointer, a legend that hides and shows
 * series. How it is drawn (the chart engine, the colours, the marks) is
 * this module's own: nothing outside it imports a chart library. */

export { AcrossFigure, ChartFigure, CurvesFigure, GRIDS_UP_TO, opensAsGrid, ScatterFigure, StripFigure, ValueFigure } from "./figures";
export type { Strip } from "./scenes";
export { type ChartSlot, type ChartSlotName, type ChartSlots, type CoordinateNames, PLACE_ALONG_TRAINING, slotName } from "./chart";
export { drawnHeightIn, FigureHeight } from "./height";
export { type FigurePreferences, useFigurePreferences } from "./preferences";
export type { ShownRange } from "./range";
export { SharedRange } from "./sharedRange";
export { figureTheme, type FigureTheme, type Scheme, withAlpha } from "./theme";
export { useFigureTheme } from "./Figure";
