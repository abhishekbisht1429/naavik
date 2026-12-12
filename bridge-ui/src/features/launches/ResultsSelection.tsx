/** One selection of the results page: the tree of runs with its own picks, whether seeds are averaged, and
 * its overview and charts; everything it holds kept under its own `keptAs`. What every selection shares
 * (the analyses, where checkpoints are placed, the tree's open branches and zoom) is the page's. */

import { Button, Group, SegmentedControl, Stack, Text, Title } from "@mantine/core";
import { useMemo, useState } from "react";

import { useKept } from "../../ui/kept";
import { plural } from "../missions/describe";
import type { AnalysedTree } from "./analysedTree";
import { type AxisKind, nodeName, type TreeNode } from "./experimentTree";
import { ExperimentTree, type Folding } from "./ExperimentTree";
import { type ChartsAsking, ResultsCharts } from "./ResultsCharts";

/** What every selection of the page is asked with and shows alike. */
export interface SelectionShared {
  /** What the charts are asked with, but whether seeds are averaged and what is picked (a selection's own). */
  asking: Omit<ChartsAsking, "picked">;
  tree: AnalysedTree;
  /** Where the checkpoints are placed, and why not by share where they cannot be. */
  along: { kind: AxisKind; onKind: (kind: AxisKind) => void; shareRefused: string | null };
  locked: (node: TreeNode) => string | null;
  fold: Folding;
  /** Whether some runs differ only in their seed (their averaging offered). */
  seeds: boolean;
  /** What could not be read of the launch's listing, said. */
  unread?: string;
}

export function ResultsSelection({ shared, keptAs }: { shared: SelectionShared; keptAs: string }) {
  const { tree, along, locked, fold, seeds, unread } = shared;
  // Nothing picked at first: the charts wait for checkpoints picked on the tree.
  const [picked, setPicked] = useKept<Set<string>>(`results-picked:${keptAs}`, () => new Set());
  const [averaged, setAveraged] = useKept<boolean>(`results-averaged:${keptAs}`, false);
  const [branch, setBranch] = useState<TreeNode | null>(null);
  const pickedCount = useMemo(() => [...picked].filter((key) => tree.pickable.has(key)).length, [picked, tree.pickable]);
  const asking: ChartsAsking = { ...shared.asking, base: { ...shared.asking.base, seed_groups: averaged }, picked };
  const scope = branch && branch.depth > 0 ? branch : null;
  const inScope = (key: string) => !scope || scope.runs.includes(key.slice(key.indexOf("@") + 1));
  return (
    <Stack gap="lg">
      <Stack gap="xs" p="sm" style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8 }}>
        <Group justify="space-between" align="baseline">
          <Title order={5}>Runs</Title>
          <Text size="xs" c="dimmed" aria-label="How many picked">{pickedCount} of {plural(tree.pickable.size, "analysed checkpoint")} picked</Text>
        </Group>
        {unread && <Text size="xs" c="dimmed">{unread}</Text>}
        <ExperimentTree runs={tree.runs} pick={{ picked, onPicked: setPicked, pickable: tree.pickable }} along={along} locked={locked} fold={fold}
          selected={branch?.id ?? null} onSelected={setBranch} />
        {tree.unlisted.length > 0 && (
          <Text size="xs" c="dimmed">
            {plural(tree.unlisted.length, "run analysis", "run analyses")} of runs the launch's listing does not have (another launch's, or
            since removed) are rows of their own, at the end.
          </Text>
        )}
        <Group gap="xs">
          <Button size="compact-xs" variant="light" onClick={() => setPicked(new Set([...picked, ...[...tree.pickable].filter(inScope)]))}>
            {scope ? `Pick every analysed checkpoint of ${nodeName(scope, tree.runs.names)}` : "Pick every analysed checkpoint"}
          </Button>
          <Button size="compact-xs" variant="subtle" disabled={pickedCount === 0}
            onClick={() => setPicked(new Set([...picked].filter((key) => !inScope(key))))}>
            {scope ? `Clear the picks of ${nodeName(scope, tree.runs.names)}` : "Clear the picks"}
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
      </Stack>
      {pickedCount === 0
        ? <Text size="sm" c="dimmed" role="status">Pick checkpoints on the tree to see their results: click an analysed one, drag across several, or pick every analysed checkpoint.</Text>
        : <ResultsCharts asking={asking} keptAs={keptAs} />}
    </Stack>
  );
}
