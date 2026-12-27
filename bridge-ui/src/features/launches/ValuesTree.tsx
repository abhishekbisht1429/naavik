/** What the analyses of the checkpoints selected recorded, as a tree of the values' names round its root (`RoundTree`), a
 * dict's entries its leaves. Out from a number, along training: a line per run on the leaf's own scale, a ring per
 * checkpoint, and at its end its value (of several: the lowest and highest), combined over each analysis's batches. A tensor says its axes.
 * One with no combine says so. A leaf clicked is charted by the page. */

import { Text } from "@mantine/core";
import { useMemo } from "react";

import { useAnalysisEach } from "../../api/analysis";
import type { ApiError } from "../../api/client";
import { PLACE_ALONG_TRAINING } from "../../ui/figures";
import { valueText } from "../../ui/format";
import { Dot, DOT } from "../../ui/tree/Dot";
import type { TreeNode } from "../../ui/tree/layout";
import { pointAt } from "../../ui/tree/round";
import { RoundTree, type Spoke } from "../../ui/tree/RoundTree";
import { recordedTree } from "../experiments/recordedTree";
import { hasValuePerAnalysis } from "./CombineControl";
import { type Leaf, type LeafLine, linesOf } from "./recordedValues";
import type { Asking } from "./ResultsSections";
import { placeText } from "./resultsTable";

/** How far to each side of its spoke a leaf's line goes at most (px). */
const MOST_SIDE = 18;
/** Up to this many points under a leaf are each a dot that says its value; past it, plain marks. */
const DOTS_UP_TO = 60;

export function ValuesTree({ name, leaves, asking, keptAs, chosen, onLeaf }: {
  /** What the root is called. */
  name: string;
  leaves: readonly Leaf[];
  asking: Pick<Asking, "base" | "checkpoints" | "running">;
  keptAs: string;
  chosen: ReadonlySet<string>;
  onLeaf: (name: string) => void;
}) {
  const byName = useMemo(() => new Map(leaves.map((leaf) => [leaf.name, leaf])), [leaves]);
  const root = useMemo(() => recordedTree(name, [...byName.keys()]), [name, byName]);
  // A request per quantity (a dict's entries together), of those with a number per analysis.
  const asked = useMemo(() => [...new Set(leaves.filter((leaf) => leaf.single && hasValuePerAnalysis(leaf.quantity)).map((leaf) => leaf.quantity.name))], [leaves]);
  const answers = useAnalysisEach("/api/v1/presentation/analysis/chart", { params: { query: asking.base } }, asked.map((quantity) => ({
    measures: [{ quantity, field: null, entry: null, change: null, distance: "l2" }], keep: [PLACE_ALONG_TRAINING], held: {}, averaged: [], bins: null,
  })), asking);
  const lines = new Map<string, LeafLine[]>();
  const failed = new Map<string, string>();
  asked.forEach((quantity, index) => {
    const error = answers[index]?.error as ApiError | null | undefined;
    if (error) failed.set(quantity, error.message);
    const chart = answers.find((answer) => answer.data?.measures[0]?.quantity === quantity)?.data;
    if (chart) leaves.filter((leaf) => leaf.quantity.name === quantity).forEach((leaf) => lines.set(leaf.name, linesOf(chart, leaf)));
  });
  const pointsOf = (leaf: string) => (lines.get(leaf) ?? []).flatMap((line) => line.points);
  const places = [...new Set([...byName.keys()].flatMap((leaf) => pointsOf(leaf).map((point) => point.at)))].sort((a, b) => a - b);
  const [low, high] = [places[0] ?? 0, places.at(-1) ?? 0];

  /** What the core says where none of the checkpoints selected has a value: not that it could not be read. */
  const nothing = (error: string | undefined) => error?.startsWith("no analysis") ?? false;
  const said = (at: number) => placeText(asking.base.along, at);
  /** Why a leaf has no number under it. */
  const without = ({ name: leaf, quantity, single }: Leaf) => (!single ? quantity.axes.map((axis) => axis.name).join(" × ")
    : quantity.combine_source === "mixed" ? "mixed combine"
    : quantity.combine === null ? "no combine"
    : !hasValuePerAnalysis(quantity) ? "a value per batch"
    : lines.has(leaf) || nothing(failed.get(quantity.name)) ? "no value" : failed.has(quantity.name) ? "not read" : "reading…");
  const combined = ({ quantity }: Leaf) => (quantity.combine_source === "mixed" || quantity.combine === null ? null
    : `${quantity.combine}${quantity.combine === "mean" && quantity.weight ? ` by ${quantity.weight}` : ""}`);
  /** At a leaf's end: its value, or the lowest and highest of several, and how it is combined over the batches. */
  const tip = (node: TreeNode) => {
    if (node.run === null) return { lines: [`${node.runs.length} values`] };
    const leaf = byName.get(node.run)!;
    const values = pointsOf(node.run).map((point) => point.value);
    if (values.length === 0) return { lines: [without(leaf)] };
    const [least, most] = [valueText(Math.min(...values)), valueText(Math.max(...values))];
    const combine = combined(leaf);
    return { lines: [least === most ? most : `${least} – ${most}`, ...(combine ? [combine] : [])],
      says: `${node.run}: ${least === most ? most : `lowest ${least}, highest ${most}`}${combine ? `; combine over batches: ${combine}` : ""}` };
  };
  /** Along a leaf's spoke, a line per run on the leaf's own scale, higher values up (or, on one straight up, to the left). */
  const lineOfRuns = ({ node, angle, radiusOf, room, scale }: Spoke) => {
    const drawn = node.run === null ? [] : lines.get(node.run) ?? [];
    const points = drawn.flatMap((line) => line.points);
    const values = points.map((point) => point.value);
    const [least, most] = [Math.min(...values), Math.max(...values)];
    const side = Math.min(MOST_SIDE, room * 0.7) * (Math.cos(angle) < -1e-6 ? 1 : -1);
    const place = (point: { at: number; value: number }) => {
      const [out, off] = [radiusOf(point.at), most > least ? side * ((2 * (point.value - least)) / (most - least) - 1) : 0];
      const along = pointAt(out, angle);
      return { x: along.x - off * Math.sin(angle), y: along.y + off * Math.cos(angle) };
    };
    const path = (line: LeafLine) => line.points.map(place).map(({ x, y }, index) => `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
    return (
      <>
        <path d={drawn.filter((line) => line.points.length > 1).map(path).join("")} fill="none" stroke="var(--tree-lit)" strokeWidth={1.4} strokeOpacity={drawn.length > 8 ? 0.4 : 0.8}
          vectorEffect="non-scaling-stroke" aria-hidden="true" />
        {points.length > DOTS_UP_TO
          ? <path d={points.map(place).map(({ x, y }) => `M${x.toFixed(1)},${y.toFixed(1)}h0`).join("")} stroke="var(--tree-lit)"
              strokeWidth={3} strokeLinecap="round" vectorEffect="non-scaling-stroke" aria-hidden="true" />
          : drawn.map((line) => line.points.map((point) => {
            const { x, y } = place(point);
            return (
              <g key={`${line.name}@${point.at}`} transform={`translate(${x},${y}) scale(${1 / scale})`}>
                <title>{`${node.run} at ${said(point.at)}: ${valueText(point.value)}${drawn.length > 1 ? ` (${line.name})` : ""}`}</title>
                <Dot kind="checkpoint" lit dense={false} x={0} y={0} radius={DOT - 1} />
              </g>
            );
          }))}
      </>
    );
  };
  return (
    <div>
      <RoundTree root={root} label="Recorded values" closedAs={`values-closed:${keptAs}`} chosen={chosen} onLeaf={onLeaf}
        hint={(leaf, picked) => `${leaf}: ${picked ? "remove its chart" : "chart it across the checkpoints selected"}`}
        axis={{ name: asking.base.along === "share" ? "training" : "iteration", low, high, ticks: places, text: said,
          closest: places.length > 1 ? Math.min(...places.slice(1).map((place, index) => place - places[index]!)) : 1 }}
        spokeName="its values" spoke={lineOfRuns} tip={tip} />
      {[...failed].filter(([, error]) => !nothing(error)).map(([quantity, error]) => (
        <Text key={quantity} size="xs" c="red">{quantity} could not be read: {error}</Text>
      ))}
    </div>
  );
}
