/** What a pin says when pointed at or focused: a dependency input (what it
 * needs, what fills it), a component's output (what it provides), a key pin
 * (the keys it reads or writes, and the component at the other end). And how
 * far past its mark a pin can be pointed at without reaching a neighbour's. */

import { type Category, describePin, type Pin } from "./wiring";

export interface PinTip {
  title: string;
  lines: string[];
}

/** A dependency input: its name, category, what it is for, and what fills it. */
export function needsTip(pin: Pin): PinTip {
  const connection = describePin(pin) + (pin.state === "unfilled" ? ": required" : "");
  return {
    title: `Needs ${pin.name}`,
    lines: [
      `a ${pin.category}${pin.local ? ", local to this component" : pin.asksRole ? " role" : ""}`,
      ...(pin.description ? [pin.description] : []),
      connection,
    ],
  };
}

/** A line out of a component: which dependency of which component it fills. */
export function linkTip(name: string, to: { consumer: string; pin: string }): PinTip {
  return { title: name, lines: [`fills ${to.pin} of ${to.consumer}`] };
}

/** A component's spare output: what it provides, dragged onto a pin it fits. */
export function outputTip(name: string, category: Category | undefined): PinTip {
  return { title: name, lines: [category ? `provides a ${category}` : "provides itself", "drag onto a pin it fits"] };
}

/** A key pin: the keys it reads or writes, and who writes or reads them. */
export function keyTip(pin: { writes: boolean; keys: string[]; with?: string; missing?: boolean }): PinTip {
  const other = pin.with
    ? `${pin.writes ? "read by" : "written by"} ${pin.with}`
    : pin.missing ? "nothing writes it" : pin.writes ? "nothing reads it" : "what writes it is not known yet";
  return { title: `${pin.writes ? "Writes" : "Reads"} ${pin.keys.join(", ")}`, lines: other ? [other] : [] };
}

/** How far past its mark (of `size`) the pin at `at` of `points` can be
 * pointed at: up to `most`, never as far as halfway to its nearest neighbour. */
export function reachOf(points: { x: number; y: number }[], at: number, size: number, most = 6): number {
  const here = points[at]!;
  const nearest = Math.min(...points.filter((_, index) => index !== at)
    .map((point) => Math.max(Math.abs(point.x - here.x), Math.abs(point.y - here.y))));
  if (!Number.isFinite(nearest)) return most;
  return Math.max(0, Math.min(most, Math.floor((nearest - size) / 2) - 1));
}
