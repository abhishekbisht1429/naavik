/** Selecting a mission's checkpoints by a rule (`CheckpointRule`): every
 * checkpoint whose iteration is a multiple of n, within a range, only each
 * experiment's newest few, of every experiment or of the ones named. It says
 * what the rule matches, and **Select matching** makes those the selection (which
 * can then be changed one by one in the grid). */

import { Button, Group, MultiSelect, NumberInput, Stack, Text } from "@mantine/core";
import { useMemo } from "react";

import { type CheckpointRule, ruleProblem, RULE_PARTS } from "../missions/draft";
import { plural } from "../missions/describe";
import { type Listed, matchingRule } from "./checkpointSelection";

const PART_LABELS: Record<(typeof RULE_PARTS)[number], { label: string; least: number }> = {
  multiple_of: { label: "Iteration a multiple of", least: 1 },
  at_least: { label: "From iteration", least: 0 },
  at_most: { label: "To iteration", least: 0 },
  latest: { label: "Only each experiment's newest", least: 1 },
};

/** How many experiments the selected `keys` (`iteration@experiment`) are of. */
function experimentsIn(keys: Set<string>): number {
  return new Set([...keys].map((key) => key.slice(key.indexOf("@") + 1))).size;
}

/** The checkpoints a valid rule matches (none for an invalid one), and the
 * line saying so, or why it matches nothing. */
export function useRuleMatches(listed: Listed, rule: CheckpointRule, experiments: string[]) {
  const problem = ruleProblem(rule);
  const matches = useMemo(() => (problem ? new Set<string>() : matchingRule(listed, rule, experiments)), [listed, rule, experiments, problem]);
  const given = RULE_PARTS.some((part) => rule[part] !== undefined);
  const said = problem ? (
    <Text size="xs" c={given ? "red" : "dimmed"}>{problem}</Text>
  ) : (
    <Text size="xs" aria-label="What the rule matches">
      matches {plural(matches.size, "checkpoint")} in {plural(experimentsIn(matches), "experiment")}
    </Text>
  );
  return { matches, problem, said };
}

export function SelectByRule({ listed, rule, experiments, matched, onRule, onExperiments, onSelect }: {
  listed: Listed;
  rule: CheckpointRule;
  /** What the rule matches (`useRuleMatches`). */
  matched: ReturnType<typeof useRuleMatches>;
  /** The experiments it chooses from; none: every one. */
  experiments: string[];
  onRule: (next: CheckpointRule) => void;
  onExperiments: (next: string[]) => void;
  /** The checkpoints it matches, to become the selection. */
  onSelect: (selected: Set<string>) => void;
}) {
  const { matches, said } = matched;
  const set = (part: (typeof RULE_PARTS)[number]) => (value: string | number) => {
    const next = { ...rule };
    if (typeof value === "number") next[part] = value;
    else delete next[part];
    onRule(next);
  };
  return (
    <Stack gap="xs" role="group" aria-label="Select by rule">
      <Group align="end" gap="sm">
        {RULE_PARTS.map((part) => (
          <NumberInput key={part} size="xs" w={190} label={PART_LABELS[part].label} placeholder="any"
            min={PART_LABELS[part].least} allowDecimal={false} allowNegative={false}
            value={rule[part] ?? ""} onChange={set(part)} />
        ))}
        <MultiSelect size="xs" w={260} label="Of the experiments" placeholder={experiments.length ? undefined : "every one"}
          data={listed.experiments.map((item) => item.experiment)} value={experiments} onChange={onExperiments}
          searchable clearable />
      </Group>
      <Group gap="sm">
        {said}
        <Button size="compact-xs" variant="light" disabled={matches.size === 0} onClick={() => onSelect(matches)}>
          Select matching
        </Button>
      </Group>
    </Stack>
  );
}
