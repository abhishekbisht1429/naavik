/** What an analysis recorded, as a tree from top to bottom (a training launch's runs are left to right): its values'
 * names split at "/", a level each, and under each leaf the line of its batches, a ring where one recorded it. The
 * batches fit the window (crowded, their dots are smaller, as a run's checkpoints are; `shown` zooms in); only many
 * values make it wider than the page, and then it scrolls sideways, the batches' scale staying at the left. Under the
 * lines, always in view: what each value is and how many batches recorded it. A leaf clicked is the page's to show
 * (`chosen`); a branch closes and opens. */

import { Group, RangeSlider, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { niceTicks } from "../../ui/axis";
import { Dot, DOT_SPACING, dotSize, RING_SPACING } from "../../ui/tree/Dot";
import type { TreeNode } from "../../ui/tree/layout";
import { NameTree, SIDE, TreeText } from "../../ui/tree/NameTree";
import { batchRange, dotsOf, type Recorded, recordedTree, together } from "./recordedTree";

/** The lines' height, and a leaf's column at least (px). */
const LINES = 300;
const LINES_PAD = 12;
const LEAST_COLUMN = 72;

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
  const [first, last] = batchRange(recorded, total);
  // The batches shown (null: all).
  const [zoomed, setZoomed] = useState<[number, number] | null>(null);
  const [low, high] = zoomed ? [Math.max(first, zoomed[0]), Math.min(last, zoomed[1])] : [first, last];
  const room = LINES - 2 * LINES_PAD;
  /** Where a batch is, from the lines' top. */
  const down = (batch: number) => (high > low ? LINES_PAD + ((batch - low) / (high - low)) * room : LINES / 2);
  const perBatch = high > low ? room / (high - low) : room;
  const ticks = high > low ? niceTicks(low, high, 6).filter((tick) => Number.isInteger(tick)) : [low];
  const heldBy = (node: TreeNode) => node.runs.map((run) => byName.get(run)!);
  const countOf = (node: TreeNode) => {
    const count = Math.max(...heldBy(node).map((each) => each.recordings));
    return `${count}${total !== null && count <= total ? ` of ${total}` : ""}`;
  };
  return (
    <Stack gap={6} className="tree-diagram">
      <NameTree root={root} label="What it recorded" closedAs={`recorded-closed:${keptAs}`} chosen={chosen} onLeaf={onLeaf}
        hint={(leaf, picked) => `${leaf}: ${picked ? "remove its chart" : "chart it by batch"}`} leastColumn={LEAST_COLUMN} bodyHeight={LINES} bodyName="its batches"
        rows={[
          { name: "kind", of: (node) => (node.run !== null ? byName.get(node.run)!.kind : `${node.runs.length} values`) },
          { name: "recorded", of: countOf, strong: true },
        ]}
        side={(top) => (
          <>
            <TreeText x={SIDE - 10} y={top - 2} textAnchor="end">batch</TreeText>
            {ticks.map((tick) => (
              <g key={tick}>
                <TreeText x={SIDE - 14} y={top + down(tick) + 3.5} textAnchor="end">{String(tick)}</TreeText>
                <line x1={SIDE - 10} x2={SIDE - 4} y1={top + down(tick)} y2={top + down(tick)} stroke="var(--tree-branch)" />
              </g>
            ))}
            <line x1={SIDE - 4} x2={SIDE - 4} y1={top + LINES_PAD} y2={top + LINES - LINES_PAD} stroke="var(--tree-branch)" />
          </>
        )}
        behind={(width, top) => now !== null && now >= low && now <= high && (
          <line x1={0} x2={width} y1={top + down(now)} y2={top + down(now)} stroke="var(--mantine-color-green-filled)" strokeDasharray="3 3">
            <title>{`running batch ${now}`}</title>
          </line>
        )}
        body={({ node, x, nameY, top, lit }) => {
          const dots = dotsOf(together(heldBy(node)), low, high, DOT_SPACING / perBatch);
          const { dense, radius } = dotSize(dots.length > 1 ? ((dots.at(-1)! - dots[0]!) / (dots.length - 1)) * perBatch : RING_SPACING);
          return (
            <>
              {/* From its name down to its last batch. */}
              <line x1={x} x2={x} y1={nameY} y2={top + down(high)} stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"}
                strokeWidth={lit ? 1.8 : 1.2} strokeOpacity={0.55} aria-hidden="true" />
              {dots.map((batch) => (
                <g key={batch}>
                  <title>{`${node.run ?? node.label} at batch ${batch}`}</title>
                  <Dot kind="checkpoint" lit dense={dense} x={x} y={top + down(batch)} radius={radius} />
                </g>
              ))}
            </>
          );
        }} />
      <Group justify="space-between" pl={SIDE} gap="md">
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
