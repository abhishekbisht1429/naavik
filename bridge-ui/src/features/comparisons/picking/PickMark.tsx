/** The mark a dot picked for comparison wears in a drawing (the mission ring, the tree): a white tick at its upper
 * right, `r` from its middle, over whatever else rings it. */

const INK = "#05060b";

export function PickMark({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  const [x, y] = [cx + r * 0.71, cy - r * 0.71];
  return (
    <g aria-label="Picked to compare" pointerEvents="none">
      <circle cx={x} cy={y} r={5.5} fill="#ffffff" stroke={INK} strokeWidth={1.2} />
      <path d={`M${x - 2.7} ${y + 0.2} l1.9 1.9 l3.5 -3.9`} fill="none" stroke={INK} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}
