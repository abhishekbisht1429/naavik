/** What an analysis recorded, as a tree from top to bottom (a training launch's runs are left to right): its values'
 * names split at "/", a level each, and under each leaf the line of its batches, a ring where one recorded it. The
 * batches fit the window (crowded, their dots are smaller, as a run's checkpoints are; `shown` zooms in); only many
 * values make it wider than the page, and then it scrolls sideways, the batches' scale staying at the left. Under the
 * lines, always in view: what each value is and how many batches recorded it. A leaf clicked is the page's to show
 * (`chosen`); a branch closes and opens. */

import { Box, Group, RangeSlider, Stack, Text } from "@mantine/core";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";

import { niceTicks } from "../../ui/axis";
import { useKept } from "../../ui/kept";
import { Dot, DOT_SPACING, dotSize, RING_SPACING } from "../../ui/tree/Dot";
import { clip, fits, LABEL_SIZE, MONO, textWidth } from "../../ui/tree/frame";
import { allExpanded, labelRow, type Placed, treeLayout, type TreeNode } from "../../ui/tree/layout";
import "../../ui/tree/tree.css";
import { useScrolled } from "../../ui/windowed";
import { batchRange, dotsOf, type Recorded, recordedTree, together } from "./recordedTree";

/** The scale's width, a level's height, the lines' height and that of a row under them (px). */
const SCALE = 74;
const LEVEL = 40;
const TREE_PAD = 18;
const LINES = 300;
const LINES_PAD = 12;
const FOOT = 18;
const NODE_HEIGHT = 20;
/** A leaf's column: as wide as its label, within these. */
const LEAST_COLUMN = 72;
const MOST_COLUMN = 180;

export function RecordedTree({ name, recorded, total, now, status, keptAs, chosen, onLeaf }: {
  /** What the root is called. */
  name: string;
  recorded: readonly Recorded[];
  /** How many batches the session goes through (null: not said). */
  total: number | null;
  /** The batch it is at while it runs (null: it does not run). */
  now: number | null;
  /** How the run stands, in words. */
  status: string;
  keptAs: string;
  /** The leaves shown (their names). */
  chosen: ReadonlySet<string>;
  onLeaf: (name: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const at = useScrolled(box);
  const byName = useMemo(() => new Map(recorded.map((each) => [each.name, each])), [recorded]);
  const root = useMemo(() => recordedTree(name, [...byName.keys()]), [name, byName]);
  // Open unless closed here: a value first recorded later is seen.
  const [closed, setClosed] = useKept<string[]>(`recorded-closed:${keptAs}`, []);
  const layout = useMemo(() => treeLayout(root, new Set([...allExpanded(root)].filter((id) => !closed.includes(id)))), [root, closed]);
  const [first, last] = batchRange(recorded, total);
  // The batches shown (null: all).
  const [zoomed, setZoomed] = useState<[number, number] | null>(null);
  const [low, high] = zoomed ? [Math.max(first, zoomed[0]), Math.min(last, zoomed[1])] : [first, last];

  const labels = layout.rows.map((node) => textWidth(node.label, LABEL_SIZE) + 26);
  const column = Math.max(LEAST_COLUMN, Math.min(MOST_COLUMN, Math.max(...labels)));
  const width = column * layout.rows.length;
  const treeHeight = TREE_PAD * 2 + layout.depth * LEVEL;
  const linesFrom = treeHeight;
  const footFrom = linesFrom + LINES;
  const height = footFrom + 2 * FOOT + 6;
  const xOf = (row: number) => (row + 0.5) * column;
  const yOfDepth = (depth: number) => TREE_PAD + depth * LEVEL;
  const room = LINES - 2 * LINES_PAD;
  const yOfBatch = (batch: number) => linesFrom + (high > low ? LINES_PAD + ((batch - low) / (high - low)) * room : LINES / 2);
  const perBatch = high > low ? room / (high - low) : room;
  // A branch's name stays in view while some of its leaves are.
  const view: [number, number] = at.width > 0 ? [at.left / column - 0.5, (at.left + at.width) / column - 0.5] : [0, layout.rows.length - 1];
  const nodeX = (placed: Placed) => xOf(labelRow(placed, view[0], view[1]));
  const byId = new Map(layout.nodes.map((placed) => [placed.node.id, placed]));
  const isOpen = (node: TreeNode) => node.children.length > 0 && !closed.includes(node.id);
  const act = (node: TreeNode) => (node.run !== null ? onLeaf(node.run)
    : setClosed((before) => (before.includes(node.id) ? before.filter((id) => id !== node.id) : [...before, node.id])));
  const kindOf = (node: TreeNode) => (node.run !== null ? byName.get(node.run)!.kind : `${node.runs.length} values`);
  const ticks = high > low ? niceTicks(low, high, 6).filter((tick) => Number.isInteger(tick)) : [low];
  const text = (content: string, x: number, y: number, more: object = {}) => (
    <text x={x} y={y} fontSize={LABEL_SIZE} fontFamily={MONO} fill="var(--tree-dim)" textAnchor="middle" {...more}>{content}</text>
  );
  return (
    <Stack gap={6} className="tree-diagram">
      <Box style={{ display: "flex" }}>
        {/* What stays at the left: the batches' scale, and what the rows under them are. */}
        <svg width={SCALE} height={height} style={{ flex: "none" }} aria-hidden="true">
          {text("batch", SCALE - 10, linesFrom - 2, { textAnchor: "end" })}
          {ticks.map((tick) => (
            <g key={tick}>
              {text(String(tick), SCALE - 14, yOfBatch(tick) + 3.5, { textAnchor: "end" })}
              <line x1={SCALE - 10} x2={SCALE - 4} y1={yOfBatch(tick)} y2={yOfBatch(tick)} stroke="var(--tree-branch)" />
            </g>
          ))}
          <line x1={SCALE - 4} x2={SCALE - 4} y1={linesFrom + LINES_PAD} y2={footFrom - LINES_PAD} stroke="var(--tree-branch)" />
          {["kind", "recorded"].map((row, index) => <g key={row}>{text(row, SCALE - 10, footFrom + (index + 1) * FOOT - 4, { textAnchor: "end" })}</g>)}
        </svg>
        <div ref={box} className="tree-scroller" style={{ overflowX: "auto", overflowY: "hidden", flex: 1, minWidth: 0 }}>
          <svg width={width} height={height} style={{ display: "block", margin: "0 auto" }}>
            <g fill="none" aria-hidden="true">
              {layout.nodes.flatMap((placed) => (isOpen(placed.node) ? placed.node.children : []).map((child) => {
                const to = byId.get(child.id)!;
                const [x0, y0, x1, y1] = [nodeX(placed), yOfDepth(placed.node.depth), nodeX(to), yOfDepth(child.depth)];
                const lit = child.runs.some((run) => chosen.has(run));
                return (
                  <path key={child.id} d={`M${x0},${y0} C${x0},${(y0 + y1) / 2} ${x1},${(y0 + y1) / 2} ${x1},${y1}`}
                    stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"} strokeWidth={lit ? 2.4 : 1.4} strokeOpacity={lit ? 0.95 : 0.6} />
                );
              }))}
            </g>
            {now !== null && now >= low && now <= high && (
              <line x1={0} x2={width} y1={yOfBatch(now)} y2={yOfBatch(now)} stroke="var(--mantine-color-green-filled)" strokeDasharray="3 3">
                <title>{`running batch ${now}`}</title>
              </line>
            )}
            {layout.rows.map((node, row) => {
              const held = node.runs.map((run) => byName.get(run)!);
              const runs = together(held);
              const x = xOf(row);
              const dots = dotsOf(runs, low, high, DOT_SPACING / perBatch);
              const spacing = dots.length > 1 ? ((dots.at(-1)! - dots[0]!) / (dots.length - 1)) * perBatch : RING_SPACING;
              const { dense, radius } = dotSize(spacing);
              const lit = node.run !== null && chosen.has(node.run);
              const count = Math.max(...held.map((each) => each.recordings));
              return (
                <g key={node.id} role="group" aria-label={`${node.run ?? node.id.slice(1)}: its batches`}>
                  {/* From its name down to its last batch. */}
                  <line x1={x} x2={x} y1={yOfDepth(node.depth)} y2={yOfBatch(high)} stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"}
                    strokeWidth={lit ? 1.8 : 1.2} strokeOpacity={0.55} aria-hidden="true" />
                  {dots.map((batch) => (
                    <g key={batch}>
                      <title>{`${node.run ?? node.label} at batch ${batch}`}</title>
                      <Dot kind="checkpoint" lit dense={dense} x={x} y={yOfBatch(batch)} radius={radius} />
                    </g>
                  ))}
                  {text(clip(kindOf(node), fits(column - 8, LABEL_SIZE)), x, footFrom + FOOT - 4)}
                  {text(`${count}${total !== null && count <= total ? ` of ${total}` : ""}`, x, footFrom + 2 * FOOT - 4, { fill: "var(--tree-ink)" })}
                </g>
              );
            })}
            <g role="tree" aria-label="What it recorded">
              {layout.nodes.map((placed) => {
                const { node } = placed;
                const branch = node.run === null;
                const span = (placed.span[1] - placed.span[0] + 1) * column;
                const whole = `${node.label}${branch && !isOpen(node) ? ` +${node.runs.length}` : ""}`;
                const label = clip(whole, fits(span - 20, LABEL_SIZE));
                const wide = textWidth(label, LABEL_SIZE) + 14;
                const [x, y] = [nodeX(placed), yOfDepth(node.depth)];
                const picked = !branch && chosen.has(node.run!);
                return (
                  <g key={node.id} className="tree-node" role="treeitem" tabIndex={0} style={{ cursor: "pointer", outline: "none" }}
                    aria-label={node.run ?? (node.depth === 0 ? node.label : node.id.slice(1))} aria-level={node.depth + 1}
                    {...(branch ? { "aria-expanded": isOpen(node) } : { "aria-selected": picked })}
                    onClick={() => act(node)}
                    onKeyDown={(event: KeyboardEvent) => {
                      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); act(node); }
                    }}>
                    <title>{branch ? `${node.label}: ${node.runs.length} values` : `${node.run}: ${picked ? "remove its chart" : "chart it by batch"}`}</title>
                    <rect x={x - wide / 2} y={y - NODE_HEIGHT / 2} width={wide} height={NODE_HEIGHT} rx={5} fill="var(--tree-ground)" />
                    <rect className="node-box" data-chosen={picked || undefined} x={x - wide / 2} y={y - NODE_HEIGHT / 2} width={wide} height={NODE_HEIGHT}
                      rx={5} fill="transparent" stroke="var(--tree-branch)" strokeOpacity={0.5} />
                    {text(label, x, y + 3.5, { fill: "var(--tree-ink)", fontWeight: branch ? 700 : 400 })}
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
      </Box>
      <Group justify="space-between" pl={SCALE} gap="md">
        <Text size="xs" c="dimmed" aria-label="How the run stands">{status}</Text>
        {/* Zoomed only where the batches are too close for a ring each. */}
        {(last - first) * RING_SPACING > room && (
          <Group gap="xs" wrap="nowrap">
            <Text size="xs" c="dimmed">batches {low}–{high}</Text>
            <RangeSlider size="xs" w={220} min={first} max={last} minRange={1} label={null} value={[low, high]}
              thumbFromLabel="First batch shown" thumbToLabel="Last batch shown"
              onChange={([from, to]) => setZoomed(from === first && to === last ? null : [from, to])} />
          </Group>
        )}
      </Group>
    </Stack>
  );
}
