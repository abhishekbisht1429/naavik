/** Which combinations of a recipe's vary rows run, chosen by ticking them. What runs and why is the bridge's to
 * say (`/vary-combinations`); a tick only writes a rule of that one combination in the draft's
 * `selection_rules`, or takes it out. A rule of more than one combination (written by hand) is shown as it is:
 * it is never changed, only removed. Used by the mission builder and by the box that launches an analysis. */

import { ActionIcon, Alert, Button, Checkbox, Code, Group, Stack, Table, Text, Tooltip } from "@mantine/core";
import { useId, useState } from "react";

import { useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced, useHeldWhile } from "../../ui/debounce";
import {
  ofOneCombination, type Problem, type Recipe, RULE_LISTS, ruleInWords, rulesCanChange, type RuleList, rulesOf, rowsOf, type SelectionRule,
  selectionRulesOf, settingLabel, valueText, withCombination, withEveryCombination, withNoneChosen, withRuleRemoved,
} from "./draft";
import { type Change, Problems } from "./RecipeRows";

type Combination = Model<"CombinationView">;

/** How long typing a vary row's values settles before its combinations are asked for again. */
const ASK_AFTER_MS = 250;

/** What a rule of each list does, before what it names. */
const DOES: Record<RuleList, string> = {
  select_only_with: "Runs only with", skip_combinations_with: "Skips",
};

/** What is wrong with one rule, or (`at` undefined) with the rules as a whole: said beside it, so without
 * the place in the file its message starts with. */
function problemsOf(problems: Problem[], list?: RuleList, at?: number): Problem[] {
  return problems.filter(({ location }) => {
    const [, inList, position] = location?.path ?? [];
    return list === undefined ? position === undefined : inList === list && position === at;
  }).map((problem) => ({ ...problem, message: problem.message.replace(/^selection_rules(\.\w+(\[\d+\])?)?:? /, "") }));
}

function RemoveRule({ rule, list, onRemove }: { rule: SelectionRule; list: RuleList; onRemove: () => void }) {
  return (
    <Tooltip label="Remove this rule">
      <ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Remove the rule: ${DOES[list]} ${ruleInWords(rule)}`} onClick={onRemove}>
        ×
      </ActionIcon>
    </Tooltip>
  );
}

/** The combinations of the recipe `index` of the job `job`, folded under how many run. Nothing while there is
 * nothing to choose: one combination, and no rule. */
export function Combinations({ job, index, recipe, change, plain = false }: {
  job: string;
  index: number;
  recipe: Recipe;
  change: Change;
  /** Named without the recipe and job (the only ones where they are shown). */
  plain?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const rows = rowsOf(recipe, "vary");
  const settled = useDebounced(JSON.stringify(rows), ASK_AFTER_MS);
  const rules = selectionRulesOf(recipe);
  const wanted = rows.length > 0 || recipe.selection_rules !== undefined;
  const asked = useDomainPost("/api/v1/vary-combinations",
    wanted ? { vary: JSON.parse(settled) as Record<string, unknown>[], selection_rules: rules } : null);
  // What is shown is one answer with the rules it was given for: never an answer with the rules of the next.
  const shown = useHeldWhile({ recipe, found: asked.data }, asked.isPlaceholderData || !asked.data);
  const found = shown.found;
  if (!wanted) return null;
  if (recipe.selection_rules !== undefined && rules === null) {
    return (
      <Group gap="xs">
        <Text size="xs" c="red">The mission file's selection_rules cannot be read: they are not lists of rules.</Text>
        <Button size="compact-xs" variant="default" tt="none" onClick={() => change((mission) => withEveryCombination(mission, job, index))}>
          Remove them and run all
        </Button>
      </Group>
    );
  }
  if (asked.error) return <Text size="xs" c="red">Which combinations run could not be worked out: {asked.error.message}</Text>;
  if (!found || (found.total <= 1 && rules === null)) return null;

  const { settings, total, running } = found;
  const choosing = rulesOf(shown.recipe, "select_only_with") !== null;
  // A row with no setting or no value yet: what is ticked now would be a rule of more than one combination later.
  const complete = settings.length === rows.length;
  const canTick = complete && rulesCanChange(recipe);
  const problems = problemsOf(found.problems).filter((problem) => !(running === 0 && problem.kind === "invalid_value"));
  const byHand = RULE_LISTS.flatMap((list) => (rulesOf(shown.recipe, list) ?? []).flatMap((rule, at) => {
    const wrong = problemsOf(found.problems, list, at);
    return wrong.length || !ofOneCombination(rule, settings) ? [{ list, rule, at, wrong }] : [];
  }));
  const isByHand = (list: RuleList, at: number) => byHand.some((each) => each.list === list && each.at === at);
  const where = plain ? "" : ` of recipe ${index + 1} in ${job}`;
  const remove = (list: RuleList, rule: SelectionRule) => change((mission) => withRuleRemoved(mission, job, index, list, rule));

  const row = (combination: Combination) => {
    const rule = Object.fromEntries(settings.map((setting, at) => [setting, combination.values[at]]));
    const matched = (list: RuleList) => combination.rules.filter((each) => each.list === list && isByHand(list, each.index));
    const skippedBy = matched("skip_combinations_with");
    const name = ruleInWords(rule);
    return (
      <Table.Tr key={JSON.stringify(combination.values)} c={combination.runs ? undefined : "dimmed"}>
        <Table.Td>
          <Checkbox size="xs" aria-label={`Run ${name}`} checked={combination.runs} disabled={!canTick || skippedBy.length > 0}
            onChange={(event) => {
              const runs = event.currentTarget.checked;
              change((mission) => withCombination(mission, job, index, rule, runs, matched("select_only_with").length > 0));
            }} />
        </Table.Td>
        {combination.values.map((value, at) => <Table.Td key={settings[at]}><Code>{valueText(value)}</Code></Table.Td>)}
        <Table.Td>
          {skippedBy.map(({ list, index: at }) => {
            const by = rulesOf(shown.recipe, list)![at]!;
            return (
              <Group key={at} gap={4} wrap="nowrap">
                <Text size="xs">skipped by the rule {ruleInWords(by)}</Text>
                <RemoveRule rule={by} list={list} onRemove={() => remove(list, by)} />
              </Group>
            );
          })}
        </Table.Td>
      </Table.Tr>
    );
  };

  return (
    <Stack gap={6} aria-label={`Combinations${where}`} role="group">
      <Group gap="xs">
        <Button size="compact-xs" variant="light" tt="none" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
          {running === total ? `All ${total} combinations run` : `${running} of ${total} combinations run`} {open ? "▴" : "▾"}
        </Button>
        {!open && running === total && <Text size="xs" c="dimmed">open to leave some out</Text>}
      </Group>
      {running === 0 && <Text size="xs" c="red">Nothing would run: tick at least one combination.</Text>}
      <Problems problems={problems} />
      {byHand.length > 0 && (
        <Stack gap={2} aria-label={`Rules${where}`} role="list">
          {byHand.map(({ list, rule, at, wrong }) => (
            <div key={`${list}:${at}`} role="listitem">
              <Group gap={4} wrap="nowrap">
                <Text size="xs">{DOES[list]} {ruleInWords(rule)}</Text>
                <RemoveRule rule={rule} list={list} onRemove={() => remove(list, rule)} />
              </Group>
              <Problems problems={wrong} />
            </div>
          ))}
        </Stack>
      )}
      {open && (
        <Stack gap={6} id={listId}>
          <Group gap="xs">
            {!choosing && (
              <Button size="compact-xs" variant="default" tt="none" disabled={!canTick}
                onClick={() => change((mission) => withNoneChosen(mission, job, index, settings))}>
                Choose only some
              </Button>
            )}
            {rules !== null && (
              <Button size="compact-xs" variant="default" tt="none" onClick={() => change((mission) => withEveryCombination(mission, job, index))}>
                Run all
              </Button>
            )}
            <Text size="xs" c="dimmed">
              {choosing ? "Only what is ticked runs. A value you add to Vary later is not run until you tick it."
                : "Untick what should not run. A value you add to Vary later runs too."}
            </Text>
          </Group>
          {!complete && <Text size="xs" c="dimmed">Give every vary row a setting and values first, then choose.</Text>}
          {found.combinations.length < total && (
            <Alert color="yellow" p="xs">
              Only the first {found.combinations.length} of {total} are listed. To leave out many at once, write selection_rules in the mission file.
            </Alert>
          )}
          <Table.ScrollContainer minWidth={0} maxHeight={360} type="native">
            <Table stickyHeader w="auto" withRowBorders={false} verticalSpacing={2} aria-label={`Combinations to run${where}`}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th w={44}>Run</Table.Th>
                  {settings.map((setting) => <Table.Th key={setting} ff="monospace">{settingLabel(setting)}</Table.Th>)}
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>{found.combinations.map(row)}</Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Stack>
      )}
    </Stack>
  );
}
