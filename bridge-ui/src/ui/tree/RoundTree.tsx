/** A tree of names round its root (a launch's runs are left to right): each part of a name on a circle of its own, the
 * circles evenly apart, and out from each leaf a spoke along an axis all share (batches, training), its least inmost,
 * with what its page draws there (`spoke`) and says at its end (`tip`). The whole fits, as high as the screen leaves
 * it; it is dragged to move and zoomed (`useSvgZoom`), and marks too close to tell apart come apart as it is. A leaf
 * clicked is the page's to show (`chosen`); a branch closes and opens, and closed it stands for its leaves. */

import { Box, Stack } from "@mantine/core";
import { type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";

import { useKept } from "../kept";
import { useSvgZoom, ZoomButtons } from "../svgZoom";
import { useScreenHeight } from "../useFillHeight";
import { useScrolled } from "../windowed";
import { RING_SPACING } from "./Dot";
import { LABEL_SIZE, MONO, textWidth } from "./frame";
import { allExpanded, treeLayout, type TreeNode } from "./layout";
import { NAME_HEIGHT, pointAt, roundLayout } from "./round";
import "./tree.css";

/** Of the screen's height, what a section's heading, status and edges take: the rest is the drawing's, so that all of
 * it is on screen at once. Never less than `LEAST_HEIGHT`; `FIRST_HEIGHT` before the screen's is known. */
const AROUND = 116;
const LEAST_HEIGHT = 320;
const FIRST_HEIGHT = 640;
/** Its width before the page's is known. */
const FIRST_WIDTH = 900;
/** Round the spokes' ends: what is written there, as high as it is; how far past them, and a line of it. */
const EDGE = 26;
const TIP = 9;
const TIP_LINE = 13;
/** Names and dots are at most this many times their size, however far it is zoomed. */
const MOST_NAME = 1.6;
/** The least distance between two values written on the axis. */
const TICK_SPACING = 16;

const degrees = (angle: number) => (angle * 180) / Math.PI;
/** Text along its spoke, the right way up. */
const upright = (angle: number) => degrees(angle) + (Math.cos(angle) < -1e-6 ? 180 : 0);

/** What the spokes run along. */
export interface SpokeAxis {
  /** Said before its first value. */
  name: string;
  low: number;
  high: number;
  /** The least distance between two marks of a spoke: zoomed in, each has room. */
  closest: number;
  /** The values worth writing, in order, the first and the last always written; and how. */
  ticks: readonly number[];
  text?: (value: number) => string;
}

/** A leaf's spoke, or that of a closed branch standing for its leaves. */
export interface Spoke {
  node: TreeNode;
  angle: number;
  /** Its leaf is chosen. */
  lit: boolean;
  /** How far out a value of the axis is, and one more of it. */
  radiusOf: (value: number) => number;
  perUnit: number;
  /** How far to each side it has to itself where the axis starts. */
  room: number;
  /** How much larger it is shown than drawn: a mark of a fixed size is drawn at 1 / `scale`. */
  scale: number;
}

export function RoundTree({ root, label, closedAs, chosen, onLeaf, hint, axis, now, spokeName, spoke, tip }: {
  /** A leaf's `run` is its whole name. */
  root: TreeNode;
  label: string;
  /** What the branches closed are kept under. */
  closedAs: string;
  chosen: ReadonlySet<string>;
  onLeaf: (name: string) => void;
  /** What a leaf says on hover. */
  hint: (name: string, picked: boolean) => string;
  axis: SpokeAxis;
  /** Where on the axis it is now, and what that says (null: nowhere). */
  now?: { at: number; says: string } | null;
  /** What a spoke is, after its leaf's name. */
  spokeName: string;
  spoke: (spoke: Spoke) => ReactNode;
  /** What is written at a spoke's end, a line each, and what it says on hover. */
  tip: (node: TreeNode) => { lines: string[]; says?: string };
}) {
  const box = useRef<HTMLDivElement>(null);
  const width = useScrolled(box).width || FIRST_WIDTH;
  const [holder, setHolder] = useState<HTMLElement | null>(null);
  const screen = useScreenHeight(holder);
  const height = screen === null ? FIRST_HEIGHT : Math.max(LEAST_HEIGHT, screen - AROUND);
  // Open unless closed here: a leaf that comes later is seen.
  const [closed, setClosed] = useKept<string[]>(closedAs, []);
  const isOpen = (node: TreeNode) => node.children.length > 0 && !closed.includes(node.id);
  const round = useMemo(() => roundLayout(treeLayout(root, new Set([...allExpanded(root)].filter((id) => !closed.includes(id)))),
    (node) => `${node.label}${node.run === null && closed.includes(node.id) ? ` +${node.runs.length}` : ""}`), [root, closed]);
  const { low, high, text = String } = axis;
  const around = (2 * Math.PI) / round.leaves.length;
  const tips = round.leaves.map(({ node }) => tip(node));
  const wideOf = (lines: string[]) => Math.max(0, ...lines.map((line) => textWidth(line, LABEL_SIZE - 1)));
  // Written along the spokes where level they would be on each other.
  const turned = round.turned || around * round.to < Math.max(...tips.map(({ lines }) => wideOf(lines))) + 8;
  const written = turned ? tips.map(({ lines, says }) => ({ lines: [lines.join(" · ")], says })) : tips;
  // As large as fits, its names no larger than they ever are.
  const fitted = Math.min(MOST_NAME, Math.min(width, height) / (2 * (round.to + EDGE)), ...round.leaves.map(({ angle }, index) => {
    const [across, down, wide] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)), wideOf(written[index]!.lines)];
    return Math.min(width / 2 / ((round.to + TIP + (turned ? wide : 0)) * across + (turned ? 0 : wide) + 6),
      height / 2 / ((round.to + TIP + (turned ? wide : 0)) * down + 14));
  }));
  const perUnit = high > low ? (round.to - round.from) / (high - low) : round.to - round.from;
  // Zoomed in as far as gives every mark room.
  const zoom = useSvgZoom(width, height, Math.max(6, Math.min(400, (1.2 * RING_SPACING) / (axis.closest * perUnit * fitted))), { free: true });
  const scale = fitted * zoom.scale;
  // What a name's size is multiplied by, for it not to grow with the drawing past `MOST_NAME`.
  const size = Math.min(1, MOST_NAME / scale);
  const radiusOf = (value: number) => (high > low ? round.from + (value - low) * perUnit : (round.from + round.to) / 2);
  const byId = new Map(round.nodes.map((each) => [each.node.id, each]));
  const act = (node: TreeNode) => (node.run !== null ? onLeaf(node.run)
    : setClosed((before) => (before.includes(node.id) ? before.filter((id) => id !== node.id) : [...before, node.id])));
  const ticks: number[] = [];
  for (const tick of axis.ticks) {
    if (ticks.length === 0 || tick === high
      || (radiusOf(tick) - radiusOf(ticks.at(-1)!) >= TICK_SPACING && radiusOf(high) - radiusOf(tick) >= TICK_SPACING)) ticks.push(tick);
  }
  return (
    <Stack ref={setHolder} className="tree-diagram">
      <Box ref={box} style={{ position: "relative", height, overflow: "hidden" }}>
        <svg ref={zoom.ref} width={width} height={height} style={{ display: "block", cursor: "grab", touchAction: "none" }}>
          <g ref={zoom.group} transform={zoom.transform}>
            <g transform={`translate(${width / 2},${height / 2}) scale(${fitted})`}>
              <g fill="none" aria-hidden="true">
                {round.circles.map((radius) => <circle key={radius} r={radius} stroke="var(--tree-column)" />)}
                {ticks.map((tick) => <circle key={`tick-${tick}`} r={radiusOf(tick)} stroke="var(--tree-column)" strokeDasharray="2 4" />)}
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
              {now && now.at >= low && now.at <= high && (
                <circle r={radiusOf(now.at)} fill="none" stroke="var(--mantine-color-green-filled)" strokeDasharray="3 3" strokeWidth={1.5 * size}>
                  <title>{now.says}</title>
                </circle>
              )}
              {round.leaves.map(({ node, radius, angle }, index) => {
                const lit = node.run !== null && chosen.has(node.run);
                const [start, last, end] = [pointAt(radius, angle), pointAt(round.to, angle), pointAt(round.to + TIP, angle)];
                const across = Math.cos(angle);
                const { lines, says } = written[index]!;
                return (
                  <g key={node.id} role="group" aria-label={`${node.run ?? node.id.slice(1)}: ${spokeName}`}>
                    <line x1={start.x} y1={start.y} x2={last.x} y2={last.y} stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"}
                      strokeWidth={lit ? 1.8 : 1.2} strokeOpacity={0.55} vectorEffect="non-scaling-stroke" aria-hidden="true" />
                    {spoke({ node, angle, lit, radiusOf, perUnit, room: Math.min(40, (around * round.from) / 2), scale })}
                    <g transform={`translate(${end.x},${end.y}) scale(${size}) rotate(${turned ? upright(angle) : 0})`}>
                      {says && <title>{says}</title>}
                      {lines.map((line, at) => (
                        <text key={at} y={3.5 + (at - (lines.length - 1) * (1 - Math.sin(angle)) / 2) * TIP_LINE}
                          textAnchor={turned ? (across < -1e-6 ? "end" : "start") : across > 0.3 ? "start" : across < -0.3 ? "end" : "middle"}
                          fontSize={LABEL_SIZE - 1} fontFamily={MONO} fill={at === 0 ? "var(--tree-ink)" : "var(--tree-dim)"}>{line}</text>
                      ))}
                    </g>
                  </g>
                );
              })}
              {/* The axis: up, between the last leaf and the first. */}
              <g aria-hidden="true">
                {ticks.map((tick, index) => (
                  <text key={tick} transform={`translate(0,${-radiusOf(tick)}) scale(${size})`} dy={3.5} textAnchor="middle" fontSize={LABEL_SIZE - 1} fontFamily={MONO}
                    fill="var(--tree-dim)" stroke="var(--tree-ground)" strokeWidth={4} paintOrder="stroke">{index === 0 ? `${axis.name} ${text(tick)}` : text(tick)}</text>
                ))}
              </g>
              <g role="tree" aria-label={label}>
                {round.nodes.map(({ node, radius, angle, label: said, wide }) => {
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
                      <title>{branch ? `${node.label}: ${node.runs.length} values` : hint(node.run!, picked)}</title>
                      <rect {...name} fill="var(--tree-ground)" />
                      <rect className="node-box" data-chosen={picked || undefined} {...name} fill="transparent" stroke="var(--tree-branch)" strokeOpacity={0.5} />
                      <text y={3.5} textAnchor="middle" fontSize={LABEL_SIZE} fontFamily={MONO} fill="var(--tree-ink)" fontWeight={branch ? 700 : 400}>{said}</text>
                    </g>
                  );
                })}
              </g>
            </g>
          </g>
        </svg>
        <ZoomButtons zoom={zoom} label={label} style={{ top: 8, right: 8 }} />
      </Box>
    </Stack>
  );
}
