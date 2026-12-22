/** A panel is drawn round what is in it: tightened when its boxes are moved
 * closer, grown when they are moved apart, nothing moving on the canvas. */

import { describe, expect, it } from "vitest";

import type { CanvasNode } from "./canvas";
import { fittedPanels } from "./SessionCanvas";

const node = (id: string, x: number, y: number, width: number, height: number, extra: Partial<CanvasNode> = {}): CanvasNode =>
  ({ id, kind: "resource", label: id, changed: 0, x, y, width, height, ...extra }) as CanvasNode;

// A panel at (100, 50), 300 x 200: its title and margins round two boxes.
const panel = node("panel-own", 100, 50, 300, 200, { kind: "panel" });
const a = node("a", 120, 90, 100, 40, { parent: "panel-own" });
const b = node("b", 280, 190, 100, 40, { parent: "panel-own" });
const nodes = [panel, a, b];
// Its margins as laid out: left 20, top 40, right 20, bottom 20.

describe("a panel drawn round what is in it", () => {
  it("is as laid out while nothing in it moved", () => {
    expect(fittedPanels(nodes, {}).get("panel-own")).toEqual({ shift: { x: 0, y: 0 }, width: 300, height: 200 });
  });

  it("gets smaller than laid out when its boxes are moved closer, keeping its margins", () => {
    // b moved (in the panel) next to a.
    const fit = fittedPanels(nodes, { b: { x: 20, y: 90 } }).get("panel-own")!;
    expect(fit.width).toBe(20 + 100 + 20);
    // Top margin, a, the 10 between them, b, bottom margin.
    expect(fit.height).toBe(40 + 40 + 10 + 40 + 20);
    expect(fit.width).toBeLessThan(panel.width);
  });

  it("grows when a box is moved out past its edge", () => {
    const fit = fittedPanels(nodes, { b: { x: 400, y: 300 } }).get("panel-own")!;
    expect(fit).toEqual({ shift: { x: 0, y: 0 }, width: 400 + 100 + 20, height: 300 + 40 + 20 });
  });

  it("moves its left and top edges in as far as what is in it moved", () => {
    // Both boxes moved right and down: the panel's origin follows them.
    const moved = { a: { x: 70, y: 110 }, b: { x: 230, y: 210 } };
    const fit = fittedPanels(nodes, moved).get("panel-own")!;
    expect(fit.shift).toEqual({ x: 50, y: 70 });
    expect(fit.width).toBe(300);
  });

  it("ignores a size an earlier version saved for it", () => {
    expect(fittedPanels(nodes, { "panel-own": { x: 100, y: 50, width: 900, height: 700 } }).get("panel-own"))
      .toEqual({ shift: { x: 0, y: 0 }, width: 300, height: 200 });
  });

  it("leaves an empty panel as laid out", () => {
    expect(fittedPanels([panel], {}).has("panel-own")).toBe(false);
  });
});
