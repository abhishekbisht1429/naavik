/** What an analysis recorded, as a tree round its root (a training launch's runs are left to right): its values' names
 * split at "/", each part on a circle of its own, the circles evenly apart, and out from each leaf the line of its
 * batches, the first inmost, a ring where one recorded it, how many did at its end. The whole fits; it is dragged to
 * move and zoomed (`useSvgZoom`), and batches too close for a ring each come apart as it is. A leaf clicked is the
 * page's to show (`chosen`); a branch closes and opens. */

import { Box, Stack, Text } from "@mantine/core";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";

import { niceTicks } from "../../ui/axis";
import { useKept } from "../../ui/kept";
import { useSvgZoom, ZoomButtons } from "../../ui/svgZoom";
import { Dot, DOT_SPACING, dotSize, RING_SPACING } from "../../ui/tree/Dot";
import { LABEL_SIZE, MONO } from "../../ui/tree/frame";
import { allExpanded, treeLayout, type TreeNode } from "../../ui/tree/layout";
import "../../ui/tree/tree.css";
import { useScreenHeight } from "../../ui/useFillHeight";
import { useScrolled } from "../../ui/windowed";
import { batchRange, dotsOf, NAME_HEIGHT, pointAt, type Recorded, recordedTree, roundLayout, together } from "./recordedTree";

/** Of the screen's height, what the section's heading, status and edges take: the rest is the drawing's, so that all of
 * it is on screen at once. Never less than `LEAST_HEIGHT`; `FIRST_HEIGHT` before the screen's is known. */
const AROUND = 116;
const LEAST_HEIGHT = 320;
const FIRST_HEIGHT = 640;
/** Its width before the page's is known. */
const FIRST_WIDTH = 900;
/** Round the lines' ends: how many batches recorded each. */
const EDGE = 26;
/** Names and dots are at most this many times their size, however far it is zoomed. */
const MOST_NAME = 1.6;

const degrees = (angle: number) => (angle * 180) / Math.PI;
/** Text along its spoke, the right way up. */
const upright = (angle: number) => degrees(angle) + (Math.cos(angle) < -1e-6 ? 180 : 0);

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
  const width = useScrolled(box).width || FIRST_WIDTH;
  const [holder, setHolder] = useState<HTMLElement | null>(null);
  const screen = useScreenHeight(holder);
  const height = screen === null ? FIRST_HEIGHT : Math.max(LEAST_HEIGHT, screen - AROUND);
  const byName = useMemo(() => new Map(recorded.map((each) => [each.name, each])), [recorded]);
  const root = useMemo(() => recordedTree(name, [...byName.keys()]), [name, byName]);
  // Open unless closed here: a value first recorded later is seen.
  const [closed, setClosed] = useKept<string[]>(`recorded-closed:${keptAs}`, []);
  const isOpen = (node: TreeNode) => node.children.length > 0 && !closed.includes(node.id);
  const round = useMemo(() => roundLayout(treeLayout(root, new Set([...allExpanded(root)].filter((id) => !closed.includes(id)))),
    (node) => `${node.label}${node.run === null && closed.includes(node.id) ? ` +${node.runs.length}` : ""}`), [root, closed]);
  const [low, high] = batchRange(recorded, total);
  // As large as fits, its names no larger than they ever are.
  const fitted = Math.min(MOST_NAME, Math.min(width, height) / (2 * (round.to + EDGE)));
  const perBatch = high > low ? (round.to - round.from) / (high - low) : round.to - round.from;
  // Zoomed in as far as gives every batch room for its ring.
  const zoom = useSvgZoom(width, height, Math.max(6, Math.min(400, (1.2 * RING_SPACING) / (perBatch * fitted))), { free: true });
  const scale = fitted * zoom.scale;
  // What a name's and a dot's size is multiplied by, for them not to grow with the drawing past `MOST_NAME`.
  const size = Math.min(1, MOST_NAME / scale);
  const radiusOf = (batch: number) => (high > low ? round.from + (batch - low) * perBatch : (round.from + round.to) / 2);
  const byId = new Map(round.nodes.map((each) => [each.node.id, each]));
  const act = (node: TreeNode) => (node.run !== null ? onLeaf(node.run)
    : setClosed((before) => (before.includes(node.id) ? before.filter((id) => id !== node.id) : [...before, node.id])));
  const ticks = high > low ? [...new Set([low, ...niceTicks(low, high, 3).filter((tick) => Number.isInteger(tick)), high])]
    .sort((a, b) => a - b).filter((tick, index, all) => tick === high || index === 0 || (radiusOf(high) - radiusOf(tick) > 16 && radiusOf(tick) - radiusOf(all[0]!) > 16))
    : [low];
  return (
    <Stack ref={setHolder} gap={6} className="tree-diagram">
      <Box ref={box} style={{ position: "relative", height, overflow: "hidden" }}>
        <svg ref={zoom.ref} width={width} height={height} style={{ display: "block", cursor: "grab", touchAction: "none" }}>
          <g ref={zoom.group} transform={zoom.transform}>
            <g transform={`translate(${width / 2},${height / 2}) scale(${fitted})`}>
              <g fill="none" aria-hidden="true">
                {round.circles.map((radius) => <circle key={radius} r={radius} stroke="var(--tree-column)" />)}
                {ticks.map((tick) => <circle key={`batch-${tick}`} r={radiusOf(tick)} stroke="var(--tree-column)" strokeDasharray="2 4" />)}
                {round.nodes.flatMap((from) => (isOpen(from.node) ? from.node.children : []).map((child) => {
                  const to = byId.get(child.id)!;
                  const middle = (from.radius + to.radius) / 2;
                  const [a, b, c, d] = [pointAt(from.radius, from.angle), pointAt(middle, from.radius === 0 ? to.angle : from.angle), pointAt(middle, to.angle), pointAt(to.radius, to.angle)];
                  const lit = child.runs.some((run) => chosen.has(run));
                  return (
                    <path key={child.id} d={`M${a.x},${a.y} C${b.x},${b.y} ${c.x},${c.y} ${d.x},${d.y}`}
                      stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"} strokeWidth={lit ? 2.4 : 1.4} strokeOpacity={lit ? 0.95 : 0.6} />
                  );
                }))}
              </g>
              {now !== null && now >= low && now <= high && (
                <circle r={radiusOf(now)} fill="none" stroke="var(--mantine-color-green-filled)" strokeDasharray="3 3" strokeWidth={1.5 * size}>
                  <title>{`running batch ${now}`}</title>
                </circle>
              )}
              {round.leaves.map(({ node, radius, angle }) => {
                const held = node.runs.map((run) => byName.get(run)!);
                const dots = dotsOf(together(held), low, high, DOT_SPACING / (perBatch * scale));
                const spacing = dots.length > 1 ? ((dots.at(-1)! - dots[0]!) / (dots.length - 1)) * perBatch * scale : RING_SPACING;
                const { dense, radius: dot } = dotSize(spacing);
                const lit = node.run !== null && chosen.has(node.run);
                const count = Math.max(...held.map((each) => each.recordings));
                const kind = node.run === null || held[0]!.kind === "scalar" ? "" : `${held[0]!.kind} `;
                const [start, last, end] = [pointAt(radius, angle), pointAt(round.to, angle), pointAt(round.to + 9, angle)];
                const across = Math.cos(angle);
                return (
                  <g key={node.id} role="group" aria-label={`${node.run ?? node.id.slice(1)}: its batches`}>
                    <line x1={start.x} y1={start.y} x2={last.x} y2={last.y} stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"}
                      strokeWidth={lit ? 1.8 : 1.2} strokeOpacity={0.55} vectorEffect="non-scaling-stroke" aria-hidden="true" />
                    {dots.map((batch) => {
                      const { x, y } = pointAt(radiusOf(batch), angle);
                      return (
                        <g key={batch} transform={`translate(${x},${y}) scale(${1 / scale})`}>
                          <title>{`${node.run ?? node.label} at batch ${batch}`}</title>
                          <Dot kind="checkpoint" lit dense={dense} x={0} y={0} radius={dot} />
                        </g>
                      );
                    })}
                    <text transform={`translate(${end.x},${end.y}) scale(${size}) rotate(${round.turned ? upright(angle) : 0})`} dy={3.5}
                      textAnchor={round.turned ? (across < -1e-6 ? "end" : "start") : across > 0.3 ? "start" : across < -0.3 ? "end" : "middle"}
                      fontSize={LABEL_SIZE - 1} fontFamily={MONO} fill="var(--tree-dim)">
                      {`${kind}${count}${total !== null && count <= total ? ` of ${total}` : ""}`}
                    </text>
                  </g>
                );
              })}
              {/* The batches' scale: up, between the last leaf and the first. */}
              <g aria-hidden="true">
                {ticks.map((tick) => (
                  <text key={tick} transform={`translate(0,${-radiusOf(tick)}) scale(${size})`} dy={3.5} textAnchor="middle" fontSize={LABEL_SIZE - 1} fontFamily={MONO}
                    fill="var(--tree-dim)" stroke="var(--tree-ground)" strokeWidth={4} paintOrder="stroke">{tick === low ? `batch ${tick}` : tick}</text>
                ))}
              </g>
              <g role="tree" aria-label="What it recorded">
                {round.nodes.map(({ node, radius, angle, label, wide }) => {
                  const branch = node.run === null;
                  const { x, y } = pointAt(radius, angle);
                  const picked = !branch && chosen.has(node.run!);
                  const name = { x: -wide / 2, y: -NAME_HEIGHT / 2, width: wide, height: NAME_HEIGHT, rx: 5 };
                  return (
                    <g key={node.id} className="tree-node" role="treeitem" tabIndex={0} style={{ cursor: "pointer", outline: "none" }}
                      transform={`translate(${x},${y}) scale(${size}) rotate(${round.turned && radius > 0 ? upright(angle) : 0})`}
                      aria-label={node.run ?? (node.depth === 0 ? node.label : node.id.slice(1))} aria-level={node.depth + 1}
                      {...(branch ? { "aria-expanded": isOpen(node) } : { "aria-selected": picked })}
                      onClick={() => act(node)}
                      onKeyDown={(event: KeyboardEvent) => {
                        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); act(node); }
                      }}>
                      <title>{branch ? `${node.label}: ${node.runs.length} values` : `${node.run}: ${picked ? "remove its chart" : "chart it by batch"}`}</title>
                      <rect {...name} fill="var(--tree-ground)" />
                      <rect className="node-box" data-chosen={picked || undefined} {...name} fill="transparent" stroke="var(--tree-branch)" strokeOpacity={0.5} />
                      <text y={3.5} textAnchor="middle" fontSize={LABEL_SIZE} fontFamily={MONO} fill="var(--tree-ink)" fontWeight={branch ? 700 : 400}>{label}</text>
                    </g>
                  );
                })}
              </g>
            </g>
          </g>
        </svg>
        <ZoomButtons zoom={zoom} label="what it recorded" style={{ top: 8, right: 8 }} />
      </Box>
      <Text size="xs" c="dimmed" aria-label="How the run stands">{status}</Text>
    </Stack>
  );
}
