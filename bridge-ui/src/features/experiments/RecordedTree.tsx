/** What an analysis recorded, as a tree of its values' names round its root (`RoundTree`), out from each leaf the line of
 * its batches: a ring where one recorded it, how many did at its end. */

import { Stack, Text } from "@mantine/core";
import { useMemo } from "react";

import { niceTicks } from "../../ui/axis";
import { Dot, DOT_SPACING, dotSize, RING_SPACING } from "../../ui/tree/Dot";
import type { TreeNode } from "../../ui/tree/layout";
import { pointAt } from "../../ui/tree/round";
import { RoundTree, type Spoke } from "../../ui/tree/RoundTree";
import { batchRange, dotsOf, type Recorded, recordedTree, together } from "./recordedTree";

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
  const byName = useMemo(() => new Map(recorded.map((each) => [each.name, each])), [recorded]);
  const root = useMemo(() => recordedTree(name, [...byName.keys()]), [name, byName]);
  const [low, high] = batchRange(recorded, total);
  const ticks = high > low ? [low, ...niceTicks(low, high, 3).filter((tick) => Number.isInteger(tick) && tick > low && tick < high), high] : [low];
  const heldBy = (node: TreeNode) => node.runs.map((run) => byName.get(run)!);
  const batches = ({ node, angle, radiusOf, perUnit, scale }: Spoke) => {
    const dots = dotsOf(together(heldBy(node)), low, high, DOT_SPACING / (perUnit * scale));
    const spacing = dots.length > 1 ? ((dots.at(-1)! - dots[0]!) / (dots.length - 1)) * perUnit * scale : RING_SPACING;
    const { dense, radius } = dotSize(spacing);
    return dots.map((batch) => {
      const { x, y } = pointAt(radiusOf(batch), angle);
      return (
        <g key={batch} transform={`translate(${x},${y}) scale(${1 / scale})`}>
          <title>{`${node.run ?? node.label} at batch ${batch}`}</title>
          <Dot kind="checkpoint" lit dense={dense} x={0} y={0} radius={radius} />
        </g>
      );
    });
  };
  const count = (node: TreeNode) => {
    const held = heldBy(node);
    const most = Math.max(...held.map((each) => each.recordings));
    const kind = node.run === null || held[0]!.kind === "scalar" ? "" : `${held[0]!.kind} `;
    return { lines: [`${kind}${most}${total !== null && most <= total ? ` of ${total}` : ""}`] };
  };
  return (
    <Stack gap={6}>
      <RoundTree root={root} label="What it recorded" closedAs={`recorded-closed:${keptAs}`} chosen={chosen} onLeaf={onLeaf}
        hint={(leaf, picked) => `${leaf}: ${picked ? "remove its chart" : "chart it by batch"}`}
        axis={{ name: "batch", low, high, closest: 1, ticks }} now={now === null ? null : { at: now, says: `running batch ${now}` }}
        spokeName="its batches" spoke={batches} tip={count} />
      <Text size="xs" c="dimmed" aria-label="How the run stands">{status}</Text>
    </Stack>
  );
}
