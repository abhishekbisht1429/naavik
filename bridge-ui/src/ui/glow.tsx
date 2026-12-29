/** Glows in an SVG drawing (the overview's, a tree's), drawn without a blur filter: a blur is drawn again over its
 * whole region at every scale the drawing is zoomed to or resized by (a line's: the whole drawing), which a zoom or a
 * drag waits on. A stroke's glow is wider, fainter strokes of it under it; a dot's, a disc fading out round it. */

/** The strokes under a line of `width` and `opacity` that make its glow (wider ones fainter). */
export function glowStrokes(width: number, opacity = 1): { strokeWidth: number; strokeOpacity: number }[] {
  return [{ strokeWidth: width + 6, strokeOpacity: 0.07 * opacity }, { strokeWidth: width + 3, strokeOpacity: 0.16 * opacity }];
}

/** A dot's halo: `colour` at `opacity` from its edge (`r`), fading out `spread` beyond it. */
export function Halo({ id, cx, cy, r, spread, colour, opacity }: {
  /** Its gradient's id, unique on the page. */
  id: string;
  cx: number; cy: number; r: number; spread: number; colour: string; opacity: number;
}) {
  const outer = r + spread;
  return (
    <>
      <radialGradient id={id} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r={outer}>
        <stop offset={r / outer} stopColor={colour} stopOpacity={opacity} />
        <stop offset={(r + spread * 0.45) / outer} stopColor={colour} stopOpacity={opacity * 0.45} />
        <stop offset={1} stopColor={colour} stopOpacity={0} />
      </radialGradient>
      <circle cx={cx} cy={cy} r={outer} fill={`url(#${id})`} pointerEvents="none" />
    </>
  );
}
