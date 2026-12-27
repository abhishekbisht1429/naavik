/** A tree of names from top to bottom (a launch's runs are left to right): a row per part of a name, a column per
 * leaf, and in each column, under the names, what its page draws of the leaf (`body`) and rows of text about it. Each column is
 * only as wide as its own name, body and rows need; only many leaves make it wider than the page, and then it scrolls sideways, what the rows are
 * staying at the left. A leaf clicked is the page's to show (`chosen`); a branch closes and opens, and closed it
 * stands for its leaves. */

import { Box } from "@mantine/core";
import { type KeyboardEvent, type ReactNode, type SVGProps, useMemo, useRef } from "react";

import { useKept } from "../kept";
import { useScrolled } from "../windowed";
import { clip, fits, LABEL_SIZE, MONO, textWidth } from "./frame";
import { allExpanded, labelRow, type Placed, type TreeLayout, treeLayout, type TreeNode } from "./layout";
import "./tree.css";

/** The width of what stays at the left, a level's height, and that of a row of text (px). */
export const SIDE = 74;
const LEVEL = 40;
const TREE_PAD = 18;
const FOOT = 18;
const NODE_HEIGHT = 20;
/** A column is at most this wide, and what is kept free round a name and round a row of text in it (px). */
const MOST_COLUMN = 180;
const NAME_PAD = 26;
const ROW_PAD = 12;

/** What a node is called where it is drawn: a closed branch with how many leaves it stands for. */
const nameOf = (node: TreeNode, open: boolean) => `${node.label}${node.run === null && !open ? ` +${node.runs.length}` : ""}`;

/** Each column's width: what its own name, its body (`least`) and its rows need; those under an open branch whose name
 * needs more share what it lacks. */
function columnWidths(layout: TreeLayout, rows: readonly NameRow[], least: number, isOpen: (node: TreeNode) => boolean): number[] {
  const named = (node: TreeNode) => textWidth(nameOf(node, isOpen(node)), LABEL_SIZE) + NAME_PAD;
  const widths = layout.rows.map((node) => Math.min(MOST_COLUMN,
    Math.max(least, named(node), ...rows.map((row) => textWidth(row.of(node), LABEL_SIZE) + ROW_PAD))));
  // Children come after their parents: the deepest first.
  for (const { node, span: [first, last] } of [...layout.nodes].reverse()) {
    if (!isOpen(node)) continue;
    const lacks = Math.min(MOST_COLUMN, named(node)) - widths.slice(first, last + 1).reduce((sum, width) => sum + width, 0);
    if (lacks > 0) for (let row = first; row <= last; row += 1) widths[row]! += lacks / (last - first + 1);
  }
  return widths;
}

/** A leaf's column, or that of a closed branch standing for its leaves. */
export interface NameColumn {
  node: TreeNode;
  /** Its middle and its width. */
  x: number;
  width: number;
  /** Where its name is, and where its body starts. */
  nameY: number;
  top: number;
  /** Its leaf is chosen. */
  lit: boolean;
}

export interface NameRow {
  name: string;
  of: (node: TreeNode) => string;
  /** The row that matters most: in the page's ink. */
  strong?: boolean;
}

/** Text as the tree writes it. */
export function TreeText({ children, ...more }: { children: string } & SVGProps<SVGTextElement>) {
  return <text fontSize={LABEL_SIZE} fontFamily={MONO} fill="var(--tree-dim)" textAnchor="middle" {...more}>{children}</text>;
}

export function NameTree({ root, label, closedAs, chosen, onLeaf, hint, leastColumn, bodyHeight, side, behind, body, bodyName, rows }: {
  /** A leaf's `run` is its whole name. */
  root: TreeNode;
  label: string;
  /** What the branches closed are kept under. */
  closedAs: string;
  chosen: ReadonlySet<string>;
  onLeaf: (name: string) => void;
  /** What a leaf says on hover. */
  hint: (name: string, picked: boolean) => string;
  /** What a body needs of its column's width. */
  leastColumn: number;
  bodyHeight: number;
  /** What stays at the left of the bodies, and what is drawn across behind them: from `top` down. */
  side?: (top: number) => ReactNode;
  behind?: (width: number, top: number) => ReactNode;
  body: (column: NameColumn) => ReactNode;
  /** What a column is, after its name. */
  bodyName: string;
  rows: readonly NameRow[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const at = useScrolled(box);
  // Open unless closed here: a leaf that comes later is seen.
  const [closed, setClosed] = useKept<string[]>(closedAs, []);
  const layout = useMemo(() => treeLayout(root, new Set([...allExpanded(root)].filter((id) => !closed.includes(id)))), [root, closed]);
  const isOpen = (node: TreeNode) => node.children.length > 0 && !closed.includes(node.id);
  const widths = columnWidths(layout, rows, leastColumn, isOpen);
  // Where each column starts, and after them where the last ends.
  const starts = widths.reduce<number[]>((all, each) => [...all, all.at(-1)! + each], [0]);
  const width = starts.at(-1)!;
  const top = TREE_PAD * 2 + layout.depth * LEVEL;
  const footFrom = top + bodyHeight;
  const height = footFrom + rows.length * FOOT + 6;
  const xOf = (row: number) => starts[row]! + widths[row]! / 2;
  const yOf = (depth: number) => TREE_PAD + depth * LEVEL;
  // A branch is over the middle of its leaves; its name stays in view while some of them are.
  const nodeX = ({ node, span: [first, last] }: Placed) => {
    const [from, to] = [xOf(first), xOf(last)];
    const placed = { node, y: (from + to) / 2, span: [from, to] as [number, number] };
    return at.width > 0 ? labelRow(placed, at.left, at.left + at.width) : placed.y;
  };
  const byId = new Map(layout.nodes.map((placed) => [placed.node.id, placed]));
  const act = (node: TreeNode) => (node.run !== null ? onLeaf(node.run)
    : setClosed((before) => (before.includes(node.id) ? before.filter((id) => id !== node.id) : [...before, node.id])));
  const rowY = (index: number) => footFrom + (index + 1) * FOOT - 4;
  return (
    <Box style={{ display: "flex" }}>
      <svg width={SIDE} height={height} style={{ flex: "none" }} aria-hidden="true">
        {side?.(top)}
        {rows.map((row, index) => <TreeText key={row.name} x={SIDE - 10} y={rowY(index)} textAnchor="end">{row.name}</TreeText>)}
      </svg>
      <div ref={box} className="tree-scroller" style={{ overflowX: "auto", overflowY: "hidden", flex: 1, minWidth: 0 }}>
        <svg width={width} height={height} style={{ display: "block", margin: "0 auto" }}>
          <g fill="none" aria-hidden="true">
            {layout.nodes.flatMap((placed) => (isOpen(placed.node) ? placed.node.children : []).map((child) => {
              const to = byId.get(child.id)!;
              const [x0, y0, x1, y1] = [nodeX(placed), yOf(placed.node.depth), nodeX(to), yOf(child.depth)];
              const lit = child.runs.some((run) => chosen.has(run));
              return (
                <path key={child.id} d={`M${x0},${y0} C${x0},${(y0 + y1) / 2} ${x1},${(y0 + y1) / 2} ${x1},${y1}`}
                  stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"} strokeWidth={lit ? 2.4 : 1.4} strokeOpacity={lit ? 0.95 : 0.6} />
              );
            }))}
          </g>
          {behind?.(width, top)}
          {layout.rows.map((node, row) => (
            <g key={node.id} role="group" aria-label={`${node.run ?? node.id.slice(1)}: ${bodyName}`}>
              {body({ node, x: xOf(row), width: widths[row]!, nameY: yOf(node.depth), top, lit: node.run !== null && chosen.has(node.run) })}
              {rows.map((each, index) => (
                <TreeText key={each.name} x={xOf(row)} y={rowY(index)} {...(each.strong && { fill: "var(--tree-ink)" })}>
                  {clip(each.of(node), fits(widths[row]! - ROW_PAD, LABEL_SIZE))}
                </TreeText>
              ))}
            </g>
          ))}
          <g role="tree" aria-label={label}>
            {layout.nodes.map((placed) => {
              const { node } = placed;
              const branch = node.run === null;
              const span = starts[placed.span[1] + 1]! - starts[placed.span[0]]!;
              const said = clip(nameOf(node, isOpen(node)), fits(span - 20, LABEL_SIZE));
              const wide = textWidth(said, LABEL_SIZE) + 14;
              const [x, y] = [nodeX(placed), yOf(node.depth)];
              const picked = !branch && chosen.has(node.run!);
              return (
                <g key={node.id} className="tree-node" role="treeitem" tabIndex={0} style={{ cursor: "pointer", outline: "none" }}
                  aria-label={node.run ?? (node.depth === 0 ? node.label : node.id.slice(1))} aria-level={node.depth + 1}
                  {...(branch ? { "aria-expanded": isOpen(node) } : { "aria-selected": picked })}
                  onClick={() => act(node)}
                  onKeyDown={(event: KeyboardEvent) => {
                    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); act(node); }
                  }}>
                  <title>{branch ? `${node.label}: ${node.runs.length} values` : hint(node.run!, picked)}</title>
                  <rect x={x - wide / 2} y={y - NODE_HEIGHT / 2} width={wide} height={NODE_HEIGHT} rx={5} fill="var(--tree-ground)" />
                  <rect className="node-box" data-chosen={picked || undefined} x={x - wide / 2} y={y - NODE_HEIGHT / 2} width={wide} height={NODE_HEIGHT}
                    rx={5} fill="transparent" stroke="var(--tree-branch)" strokeOpacity={0.5} />
                  <TreeText x={x} y={y + 3.5} fill="var(--tree-ink)" fontWeight={branch ? 700 : 400}>{said}</TreeText>
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </Box>
  );
}
