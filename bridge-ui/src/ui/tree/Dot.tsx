/** A tree's dots along a line (a run's checkpoints; the batches that recorded a value): how each is drawn, and how
 * they are when crowded: rings where there is room, smaller filled dots where there is not. */

export const DOT = 4;
/** Dots further apart than this (px) are drawn as rings; closer, as smaller filled dots. */
export const RING_SPACING = 14;
/** Two dots closer than this (px) on one line: one is drawn. */
export const DOT_SPACING = 2;

/** How dots `spacing` px apart are drawn. */
export function dotSize(spacing: number): { dense: boolean; radius: number } {
  const dense = spacing < RING_SPACING;
  return { dense, radius: dense ? Math.max(1.6, Math.min(DOT, spacing / 2.6)) : DOT };
}

/** What a checkpoint's dot is: selected, analysed, or neither. */
export type DotKind = "checkpoint" | "analysed" | "selected";

/** How a dot of `kind` is drawn (on the rows and in the legend alike). `lit`: every checkpoint in the tree's light
 * (a launch's page: a ring each, an analysed one with a centre); otherwise one not analysed is a plain grey dot.
 * `dense`: dots too close for rings, drawn as small filled dots. */
function dotLook(kind: DotKind, lit: boolean, dense: boolean): {
  className: string; fill: string; fillOpacity?: number; stroke: string; strokeWidth: number; centre: boolean;
} {
  if (kind === "selected") return { className: "dot tree-dot-selected", fill: "var(--ui-highlight)", stroke: "var(--tree-lit)", strokeWidth: 1.25, centre: false };
  if (kind === "analysed") {
    return dense && lit
      ? { className: "dot tree-dot-analysed", fill: "var(--tree-lit)", stroke: "none", strokeWidth: 0, centre: false }
      : { className: "dot tree-dot-analysed", fill: "var(--mantine-color-body)", stroke: "var(--tree-lit)", strokeWidth: 1.6, centre: lit };
  }
  if (lit) {
    return dense
      ? { className: "dot tree-dot-saved", fill: "var(--tree-lit)", fillOpacity: 0.45, stroke: "none", strokeWidth: 0, centre: false }
      : { className: "dot tree-dot-saved", fill: "var(--mantine-color-body)", stroke: "var(--tree-lit)", strokeWidth: 1.25, centre: false };
  }
  return dense
    ? { className: "dot", fill: "var(--mantine-color-gray-5)", stroke: "none", strokeWidth: 0, centre: false }
    : { className: "dot", fill: "var(--mantine-color-body)", stroke: "var(--mantine-color-gray-6)", strokeWidth: 1.25, centre: false };
}

/** A dot drawn as `dotLook` says, centred at (`x`, `y`). */
export function Dot({ kind, lit, dense, x, y, radius }: { kind: DotKind; lit: boolean; dense: boolean; x: number; y: number; radius: number }) {
  const look = dotLook(kind, lit, dense);
  return (
    <>
      <circle className={look.className} cx={x} cy={y} r={radius} fill={look.fill} fillOpacity={look.fillOpacity}
        stroke={look.stroke} strokeWidth={look.strokeWidth} />
      {look.centre && <circle className="tree-dot-centre" cx={x} cy={y} r={Math.max(1.2, radius - 2.4)} />}
    </>
  );
}
