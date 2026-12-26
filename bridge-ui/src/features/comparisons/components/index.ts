/** The components of sides compared: the layout of session files against session files (`FILES_LAYOUT`, for
 * `overview/sidesLayouts`), and its parts for the other layouts: the drawing of two sides' components
 * (`PairDrawing`, "what differs" as a drawing) and what it is drawn from (`useComponentsCompared`). */

import type { LayoutParts } from "../overview/sidesLayouts";
import { SidesVerdict } from "../overview/SidesVerdict";
import { FilesCompared } from "./FilesCompared";

/** Session files against session files: their components over the ring, the verdict beside it as runs have. */
export const FILES_LAYOUT: LayoutParts = { Above: FilesCompared, Beside: SidesVerdict };

export { FilesCompared } from "./FilesCompared";
export { PairDrawing, type PairDrawingProps } from "./PairDrawing";
export { type ComponentsRead, useComponentsCompared } from "./useComponentsCompared";
export { ComponentsTable } from "./ComponentsTable";
export type { Compared, Pair } from "./compared";
