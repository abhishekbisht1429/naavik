/** What the analyses of the checkpoints selected recorded, as a tree of the values' names (`NameTree`), a dict's entries
 * its leaves. Under a number: its value, combined over each analysis's batches; at several checkpoints or of several
 * runs, a line per run along training, on the leaf's own scale, with its highest and lowest. A tensor says its axes.
 * One with no combine says so. A leaf clicked is charted by the page. */

import { Text } from "@mantine/core";
import { useMemo } from "react";

import { useAnalysisEach } from "../../api/analysis";
import type { ApiError } from "../../api/client";
import { PLACE_ALONG_TRAINING } from "../../ui/figures";
import { valueText } from "../../ui/format";
import { Dot, DOT } from "../../ui/tree/Dot";
import type { TreeNode } from "../../ui/tree/layout";
import { type NameColumn, type NameRow, NameTree } from "../../ui/tree/NameTree";
import { recordedTree } from "../experiments/recordedTree";
import { hasValuePerAnalysis } from "./CombineControl";
import { type Leaf, type LeafLine, linesOf } from "./recordedValues";
import type { Asking } from "./ResultsSections";
import { placeText } from "./resultsTable";

/** The lines' height (nothing to draw a line of: a stub), and how wide they need a column (px). */
const LINES = 72;
const STUB = 10;
const PAD = 10;
const LINES_WIDTH = 64;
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
  const places = [...byName.keys()].flatMap((leaf) => pointsOf(leaf).map((point) => point.at));
  const [low, high] = [Math.min(...places), Math.max(...places)];
  const several = [...byName.keys()].some((leaf) => pointsOf(leaf).length > 1);

  /** What the core says where none of the checkpoints selected has a value: not that it could not be read. */
  const nothing = (error: string | undefined) => error?.startsWith("no analysis") ?? false;
  const said = (at: number) => placeText(asking.base.along, at);
  /** Why a leaf has no number under it. */
  const without = ({ name: leaf, quantity, single }: Leaf) => (!single ? quantity.axes.map((axis) => axis.name).join(" × ")
    : quantity.combine_source === "mixed" ? "mixed combine"
    : quantity.combine === null ? "no combine"
    : !hasValuePerAnalysis(quantity) ? "a value per batch"
    : lines.has(leaf) || nothing(failed.get(quantity.name)) ? "no value" : failed.has(quantity.name) ? "not read" : "reading…");
  const ofLeaf = (row: (leaf: Leaf, points: { at: number; value: number }[]) => string) => (node: TreeNode) =>
    (node.run === null ? "" : row(byName.get(node.run)!, pointsOf(node.run)));
  const extreme = (which: (...values: number[]) => number) => (points: { value: number }[]) => valueText(which(...points.map((point) => point.value)));
  /** The first row of numbers: a closed branch says how many values it stands for. */
  const numbers = (of: (points: { value: number }[]) => string) => (node: TreeNode) => (node.run === null ? `${node.runs.length} values`
    : ofLeaf((leaf, points) => (points.length > 0 ? of(points) : without(leaf)))(node));
  const rows: NameRow[] = [
    ...(several
      ? [{ name: "highest", of: numbers(extreme(Math.max)), strong: true },
        { name: "lowest", of: ofLeaf((_, points) => (points.length > 0 ? extreme(Math.min)(points) : "")), strong: true }]
      : [{ name: "value", of: numbers((points) => valueText(points[0]!.value)), strong: true }]),
    { name: asking.base.along === "share" ? "training" : "iteration", of: ofLeaf((_, points) => {
      const at = points.map((point) => point.at);
      const [from, to] = [Math.min(...at), Math.max(...at)];
      return at.length === 0 ? "" : from === to ? said(from) : `${said(from)}–${said(to)}`;
    }) },
    { name: "combine", of: ofLeaf(({ quantity }) => (quantity.combine_source === "mixed" ? "mixed"
      : `${quantity.combine ?? "none"}${quantity.combine === "mean" && quantity.weight ? ` by ${quantity.weight}` : ""}`)) },
  ];
  const body = ({ node, x, width, nameY, top, lit }: NameColumn) => {
    const drawn = node.run === null ? [] : lines.get(node.run) ?? [];
    const points = drawn.flatMap((line) => line.points);
    if (points.length < 2) {
      return <line x1={x} x2={x} y1={nameY} y2={top + (several ? LINES : STUB) - 4} stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"} strokeOpacity={0.55} aria-hidden="true" />;
    }
    const values = points.map((point) => point.value);
    const [least, most] = [Math.min(...values), Math.max(...values)];
    const across = (at: number) => (high > low ? x - width / 2 + PAD + ((at - low) / (high - low)) * (width - 2 * PAD) : x);
    const up = (value: number) => top + (most > least ? PAD + ((most - value) / (most - least)) * (LINES - 2 * PAD) : LINES / 2);
    const path = (line: LeafLine) => line.points.map((point, index) => `${index ? "L" : "M"}${across(point.at).toFixed(1)},${up(point.value).toFixed(1)}`).join("");
    return (
      <>
        <line x1={x} x2={x} y1={nameY} y2={top} stroke={lit ? "var(--tree-lit)" : "var(--tree-branch)"} strokeOpacity={0.55} aria-hidden="true" />
        <path d={drawn.map(path).join("")} fill="none" stroke="var(--tree-lit)" strokeWidth={1.4} strokeOpacity={drawn.length > 8 ? 0.4 : 0.8} aria-hidden="true" />
        {points.length > DOTS_UP_TO
          ? <path d={points.map((point) => `M${across(point.at).toFixed(1)},${up(point.value).toFixed(1)}h0`).join("")} stroke="var(--tree-lit)"
              strokeWidth={3} strokeLinecap="round" aria-hidden="true" />
          : drawn.map((line) => line.points.map((point) => (
            <g key={`${line.name}@${point.at}`}>
              <title>{`${node.run} at ${said(point.at)}: ${valueText(point.value)}${drawn.length > 1 ? ` (${line.name})` : ""}`}</title>
              <Dot kind="checkpoint" lit dense={false} x={across(point.at)} y={up(point.value)} radius={DOT - 1} />
            </g>
          )))}
      </>
    );
  };
  return (
    <div className="tree-diagram">
      <NameTree root={root} label="Recorded values" closedAs={`values-closed:${keptAs}`} chosen={chosen} onLeaf={onLeaf}
        hint={(leaf, picked) => `${leaf}: ${picked ? "remove its chart" : "chart it across the checkpoints selected"}`}
        leastColumn={several ? LINES_WIDTH : 0} bodyHeight={several ? LINES : STUB} body={body} bodyName="its values" rows={rows} />
      {[...failed].filter(([, error]) => !nothing(error)).map(([quantity, error]) => (
        <Text key={quantity} size="xs" c="red">{quantity} could not be read: {error}</Text>
      ))}
    </div>
  );
}
