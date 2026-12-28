/** The strip of a tree's level headings: one over each column that shows one level, its name as fits (whole on
 * hover), centred on its column's line. A heading dragged to another column's place, or moved with Alt and an arrow
 * key, moves its level (`onMove`); one that can be removed has a × after its name. `useLevelDrag` is the drag: the
 * headings start it, and so may anything else dragged in as a level (a level offered beside the tree); the drawing
 * they are in gives it the pointer as it moves and is let go. In a drawing that zooms the strip may be pinned to its
 * top (`pinned`: the zoom's `pin` and `scale`): each heading then stays over its column, as large as it is. */

import { type PointerEvent as ReactPointerEvent, type ReactNode, useState } from "react";

import type { SvgZoom } from "../svgZoom";

import { clip, fits, HEADER, HEADING_BASELINE, HEADING_SIZE, SANS_CHAR, textWidth } from "./frame";

/** The room a heading's × takes after its name (px): a column that shows its name whole is that much wider. */
export const REMOVE_ROOM = 14;

/** How far a press moves before it is a drag, not a click (px). */
const DRAG_FROM = 4;

/** A level's heading: its name whole, its column's line, and how much room its name has. */
export interface Heading {
  level: string;
  name: string;
  x: number;
  room: number;
  /** Whether the tree may be split no more by it (a level that was added). */
  removable?: boolean;
}

export interface LevelDrag {
  /** The level dragged and how far (null: none); `adding`: one dragged in, not a heading yet. */
  now: { level: string; x0: number; x: number; adding: boolean } | null;
  /** A press on `level` at `x` across the drawing. */
  start: (level: string, x: number, adding?: boolean) => void;
  /** The pointer moved to `x`, was let go, or was lost: `move` and `end` say whether a drag was going on (the
   * drawing's own gestures then stand back). */
  move: (x: number) => boolean;
  end: () => boolean;
  cancel: () => void;
  /** How far `level` is drawn from its place (0: not dragged, or not yet far enough to be a drag). */
  moved: (level: string) => number;
}

/** A drag of a level over `headings`: let go, `onDrop` is told the level and the place among the other headings it was
 * let go at (before the first whose line is past the pointer), or null where it was let go in place (a click). */
export function useLevelDrag(headings: readonly Heading[], onDrop: (level: string, to: number | null, adding: boolean) => void): LevelDrag {
  const [now, setNow] = useState<LevelDrag["now"]>(null);
  return {
    now,
    start: (level, x, adding = false) => setNow({ level, x0: x, x, adding }),
    move: (x) => {
      if (!now) return false;
      setNow({ ...now, x });
      return true;
    },
    end: () => {
      if (!now) return false;
      setNow(null);
      onDrop(now.level, Math.abs(now.x - now.x0) < DRAG_FROM ? null : dropPlace(headings, now.level, now.x), now.adding);
      return true;
    },
    cancel: () => setNow(null),
    moved: (level) => (now?.level === level && Math.abs(now.x - now.x0) >= DRAG_FROM ? now.x - now.x0 : 0),
  };
}

/** Where `level` let go at `x` goes: among the other headings, before the first whose line is past it. */
function dropPlace(headings: readonly Heading[], level: string, x: number): number {
  return headings.filter((heading) => heading.level !== level && heading.x < x).length;
}

export function LevelHeadings({ headings, drag, pointerX, onMove, onRemove, onOpen, fit = clip, pinned }: {
  headings: readonly Heading[];
  drag: LevelDrag;
  /** Where a pointer is across the drawing. */
  pointerX: (event: ReactPointerEvent<SVGElement>) => number;
  /** `level` moved to place `to` among the headings (Alt and an arrow key). */
  onMove: (level: string, to: number) => void;
  /** The tree split no more by a `removable` level. */
  onRemove?: (level: string) => void;
  /** A heading asked for what it offers by the keys (Enter, Space); a click is the drag's, let go in place. */
  onOpen?: (level: string) => void;
  /** A name made to fit so many characters (cut at the end when left out). */
  fit?: (text: string, characters: number) => string;
  /** The zoom of the drawing they are pinned to the top of (`SvgZoom.pinned` holds them): none, they are drawn
   * where they are, as part of what zooms. */
  pinned?: { pin: (x: number) => { transform: string; "data-pin-x"?: number }; scale: SvgZoom["scale"] };
}) {
  const dragged = drag.now && drag.moved(drag.now.level) !== 0 ? drag.now : null;
  // Pinned, a heading is as large as it is while the drawing under it is larger: it follows the pointer by as much.
  const scale = pinned?.scale ?? 1;
  const over = (key: string, x: number, drawn: ReactNode) => (pinned ? <g key={key} {...pinned.pin(x)}>{drawn}</g> : drawn);
  return (
    <>
      {headings.map(({ level, name: whole, x, room, removable = false }, place) => {
        const name = fit(whole, fits(room - (removable ? REMOVE_ROOM : 0), HEADING_SIZE, SANS_CHAR));
        const width = textWidth(name, HEADING_SIZE, SANS_CHAR);
        const dragging = dragged?.level === level && !dragged.adding;
        return over(level, x,
          <g key={level} className="tree-heading" role="button" tabIndex={0} data-level={level} data-no-pan
            aria-label={`Level ${whole}: drag it to another column, or Alt and an arrow key, to split by it earlier or later`}
            transform={dragging ? `translate(${drag.moved(level) * scale}, 0)` : undefined}
            style={{ cursor: dragging ? "grabbing" : "grab", outline: "none" }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              event.currentTarget.ownerSVGElement?.setPointerCapture?.(event.pointerId);
              drag.start(level, pointerX(event));
            }}
            aria-haspopup={onOpen ? "menu" : undefined}
            onKeyDown={(event) => {
              if (onOpen && !event.altKey && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onOpen(level); return; }
              if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
              event.preventDefault();
              onMove(level, place + (event.key === "ArrowLeft" ? -1 : 1));
            }}>
            <title>{`${whole}: drag to split by it earlier or later`}</title>
            <rect className="heading-box" x={x - width / 2 - 6} y={6} width={width + 12 + (removable ? REMOVE_ROOM : 0)} height={20} rx={5}
              fill={dragging ? "var(--tree-drag-fill)" : "transparent"} />
            <text x={x} y={HEADING_BASELINE} textAnchor="middle" fontSize={HEADING_SIZE} fontWeight={700}
              fill={dragging ? "var(--tree-drag-ink)" : "var(--tree-heading)"}>{name}</text>
            {removable && onRemove && (
              <text x={x + width / 2 + 4} y={HEADING_BASELINE} fontSize={11} fill="var(--tree-dim)" role="button" aria-label={`Split no more by ${whole}`}
                style={{ cursor: "pointer" }} onPointerDown={(event) => event.stopPropagation()}
                onClick={() => onRemove(level)}><title>{`Hide the ${whole} column: split no more by it`}</title>×</text>
            )}
          </g>,
        );
      })}
      {dragged && <DropLine headings={headings} level={dragged.level} x={dragged.x} over={over} />}
    </>
  );
}

/** Ground over a part of the headings' row, from `x` for `width`: what is held there (the buttons at its left, the
 * scores' heading at its right) is not written over by the headings, which pass under it. */
export function HeldGround({ x, width }: { x: number; width: number }) {
  return <rect x={x} y={0} width={width} height={HEADER - 4} fill="var(--tree-ground)" data-held-ground />;
}

/** Where a level dragged to `x` would go: a line before the column it would take (after the last, past them all). */
function DropLine({ headings, level, x, over }: {
  headings: readonly Heading[]; level: string; x: number; over: (key: string, x: number, drawn: ReactNode) => ReactNode;
}) {
  const others = headings.filter((heading) => heading.level !== level);
  if (others.length === 0) return null;
  const before = others[dropPlace(headings, level, x)];
  const last = others[others.length - 1]!;
  const at = before ? before.x - before.room / 2 - 10 : last.x + last.room / 2 + 10;
  return over("drop", at,
    <line x1={at} x2={at} y1={4} y2={30} stroke="var(--tree-drag-ink)" strokeWidth={2} aria-hidden="true" pointerEvents="none" />);
}
