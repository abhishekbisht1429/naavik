/** One selection of the results page: the tree of runs with its own selected checkpoints, whether seeds are averaged, and
 * its overview and charts; everything it holds kept under its own `keptAs`. What every selection shares
 * (the analyses, where checkpoints are placed, the tree's open branches and zoom) is the page's. */

import { Button, Group, SegmentedControl, Stack, Text } from "@mantine/core";
import { type ReactNode, useMemo, useState } from "react";

import { useKept } from "../../ui/kept";
import { plural } from "../missions/describe";
import { RunsBox } from "./AnalysesStanding";
import type { AnalysedTree } from "./analysedTree";
import { type AxisKind, type CheckpointMark, nodeName, type TreeNode } from "./experimentTree";
import type { Folding } from "./ExperimentTree";
import { RunsTree } from "./RunsTree";
import { type ChartsAsking, ResultsCharts } from "./ResultsCharts";

/** What every selection of the page is asked with and shows alike. */
export interface SelectionShared {
  /** What the charts are asked with, but whether seeds are averaged and what is selected (a selection's own). */
  asking: Omit<ChartsAsking, "selected">;
  tree: AnalysedTree;
  /** Where the checkpoints are placed, and why not by share where they cannot be. */
  along: { kind: AxisKind; onKind: (kind: AxisKind) => void; shareRefused: string | null };
  locked: (node: TreeNode) => string | null;
  fold: Folding;
  /** Whether some runs differ only in their seed (their averaging offered). */
  seeds: boolean;
  /** What could not be read of the launch's listing, said. */
  unread?: string;
  /** Every analysed checkpoint is selected when the selection is first shown; else none is. */
  allFirst?: boolean;
  /** Where the analyses without results stand: a mark on each one's checkpoint, and what is said under the tree
   * (one analysis launch's results on its own page). */
  marks?: ReadonlyMap<string, CheckpointMark>;
  standing?: ReactNode;
}

export function ResultsSelection({ shared, keptAs }: { shared: SelectionShared; keptAs: string }) {
  const { tree, along, locked, fold, seeds, unread, marks, standing } = shared;
  // Nothing selected at first: the charts wait for checkpoints selected on the tree (`allFirst`: every one is).
  const [selected, setSelected] = useKept<Set<string>>(`results-selected:${keptAs}`, () => new Set(shared.allFirst ? tree.selectable : []));
  const [averaged, setAveraged] = useKept<boolean>(`results-averaged:${keptAs}`, false);
  const [branch, setBranch] = useState<TreeNode | null>(null);
  const selectedCount = useMemo(() => [...selected].filter((key) => tree.selectable.has(key)).length, [selected, tree.selectable]);
  const asking: ChartsAsking = { ...shared.asking, base: { ...shared.asking.base, seed_groups: averaged }, selected };
  const scope = branch && branch.depth > 0 ? branch : null;
  const inScope = (key: string) => !scope || scope.runs.includes(key.slice(key.indexOf("@") + 1));
  return (
    <Stack gap="lg">
      <RunsBox aside={<Text size="xs" c="dimmed" aria-label="How many selected">{selectedCount} of {plural(tree.selectable.size, "analysed checkpoint")} selected</Text>}>
        {unread && <Text size="xs" c="dimmed">{unread}</Text>}
        <RunsTree comparing runs={tree.runs} selecting={{ selected, onSelected: setSelected, selectable: tree.selectable }} along={along} locked={locked} fold={fold}
          marks={marks} branch={branch?.id ?? null} onBranch={setBranch} />
        {standing}
        {tree.unlisted.length > 0 && (
          <Text size="xs" c="dimmed">
            {plural(tree.unlisted.length, "run analysis", "run analyses")} of runs the launch's listing does not have (another launch's, or
            since removed) are rows of their own, at the end.
          </Text>
        )}
        <Group gap="xs">
          <Button size="compact-xs" variant="light" onClick={() => setSelected(new Set([...selected, ...[...tree.selectable].filter(inScope)]))}>
            {scope ? `Select all analysed in ${nodeName(scope, tree.runs.names)}` : "Select all analysed"}
          </Button>
          <Button size="compact-xs" variant="subtle" disabled={selectedCount === 0}
            onClick={() => setSelected(new Set([...selected].filter((key) => !inScope(key))))}>
            {scope ? `Clear selection in ${nodeName(scope, tree.runs.names)}` : "Clear selection"}
          </Button>
        </Group>
        {seeds && (
          <Stack gap={2}>
            <Text size="xs" fw={500}>Training runs</Text>
            <SegmentedControl size="xs" w="fit-content" aria-label="Training runs" value={averaged ? "averaged" : "each"}
              onChange={(value) => setAveraged(value === "averaged")}
              data={[{ value: "each", label: "each run" }, { value: "averaged", label: "runs that differ only in seed, averaged" }]} />
          </Stack>
        )}
      </RunsBox>
      {selectedCount === 0
        ? <Text size="sm" c="dimmed" role="status">Select analysed checkpoints on the tree to chart their results: click one, drag across several, or Select all analysed.</Text>
        : <ResultsCharts asking={asking} keptAs={keptAs} />}
    </Stack>
  );
}
