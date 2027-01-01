/** A mission file's job as a tree to read, always open: each recipe, how many experiments it makes,
 * and under it the session it runs, each setting it changes (with its value), each setting it varies
 * (with its values: every combination is an experiment, or those its rules choose) and the launch whose checkpoints it analyses.
 * Read from the file alone, nothing compiled. */

import { Code, Group, Text } from "@mantine/core";

import { AnchorLink } from "../../ui/links";
import { StaticTree, type StaticTreeNode } from "../../ui/StaticTree";
import { plural, type RecipeExperiments } from "./describe";
import { addressLabel, addressOfRow, type Job, type Recipe, recipeSessionsOf, recipesOf, RULE_LISTS, ruleInWords, rulesOf, rowsOf, valueText } from "./draft";
import { launchPage, sessionPage } from "../home/pages";

/** A session file, opening its canvas (`/configs/$` would edit it as fields). */
export function SessionLink({ path, size = "sm" }: { path: string; size?: "xs" | "sm" }) {
  return <AnchorLink {...sessionPage(path)} ff="monospace" size={size} style={{ overflowWrap: "anywhere" }}>{path}</AnchorLink>;
}

/** A branch's kind (`runs`, `changes`, ...) then what it says. */
function Branch({ kind, children }: { kind: string; children: React.ReactNode }) {
  return (
    <Group gap={8} wrap="wrap" align="baseline">
      <Text size="sm" c="dimmed" w={64} style={{ flexShrink: 0 }}>{kind}</Text>
      {children}
    </Group>
  );
}

/** A setting a row names, as a person reads it (`component: a.b`). */
function settingOf(row: Record<string, unknown>): string {
  const address = addressOfRow(row);
  return address ? addressLabel(address) : "?";
}

function Setting({ row }: { row: Record<string, unknown> }) {
  return <Text size="sm" ff="monospace" span>{settingOf(row)}</Text>;
}

/** Values as chips, each apart. */
function Values({ values }: { values: unknown[] }) {
  return (
    <Group gap={6} wrap="wrap">
      {values.map((value, index) => (
        <Code key={index} fz="sm">{valueText(value)}</Code>
      ))}
    </Group>
  );
}

/** "2 × 3 = 6 combinations", or "3 values" for one setting; and how many of them run when not all do. */
function combinationsText(rows: Record<string, unknown>[], made: RecipeExperiments | undefined): string {
  const sizes = rows.map((row) => (Array.isArray(row.values) ? row.values.length : 1));
  const all = sizes.length === 1 ? plural(sizes[0]!, "value")
    : made ? `${sizes.join(" × ")} = ${plural(made.combinations, "combination")}` : sizes.join(" × ");
  return made && made.combinations_run !== made.combinations ? `${all}, ${made.combinations_run} of them run` : all;
}

/** The most rules listed: one per box ticked in the builder, they can be many. */
const MOST_RULES = 10;
/** What a rule of each list does, before what it names. */
const DOES = { select_only_with: "only with", skip_combinations_with: "not with" } as const;

function recipeNode(recipe: Recipe, index: number, made: RecipeExperiments | undefined): StaticTreeNode {
  const name = String(recipe.name ?? index + 1);
  const sessions = recipeSessionsOf(recipe);
  const overrides = rowsOf(recipe, "overrides");
  const varies = rowsOf(recipe, "vary");
  const source = recipe.from_mission;
  const analyses = source && typeof source === "object" && "id" in source ? String((source as { id: unknown }).id) : null;
  const children: StaticTreeNode[] = [{
    key: "runs",
    label: (
      <Branch kind="runs">
        {sessions.length
          ? sessions.map((path) => <SessionLink key={path} path={path} />)
          : <Text size="sm">the session file above</Text>}
      </Branch>
    ),
  }];
  if (overrides.length > 0) {
    children.push({
      key: "changes", ariaLabel: "Changes",
      label: <Branch kind="changes"><Text size="sm">{plural(overrides.length, "setting")}</Text></Branch>,
      children: overrides.map((row, at) => ({
        key: String(at),
        label: (
          <Group gap={6} wrap="wrap" align="baseline">
            <Setting row={row} />
            {"remove" in row
              ? <Text size="sm" c="dimmed" span>removed</Text>
              : <><Text size="sm" c="dimmed" span>=</Text><Values values={[row.value]} /></>}
          </Group>
        ),
      })),
    });
  }
  if (varies.length > 0) {
    children.push({
      key: "varies", ariaLabel: "Varies",
      label: <Branch kind="varies"><Text size="sm">{combinationsText(varies, made)}</Text></Branch>,
      children: varies.map((row, at) => ({
        key: String(at),
        label: (
          <Group gap={10} wrap="wrap" align="baseline">
            <Setting row={row} />
            <Values values={Array.isArray(row.values) ? row.values : [row.values]} />
          </Group>
        ),
      })),
    });
  }
  const rules = RULE_LISTS.flatMap((list) => (rulesOf(recipe, list) ?? []).map((rule) => ({ list, rule })));
  if (rules.length > 0) {
    children.push({
      key: "chooses", ariaLabel: "Chooses",
      label: <Branch kind="chooses"><Text size="sm">{plural(rules.length, "rule")} for which combinations run</Text></Branch>,
      children: [...rules.slice(0, MOST_RULES).map(({ list, rule }, at) => ({
        key: String(at),
        label: (
          <Group gap={6} wrap="wrap" align="baseline">
            <Text size="sm" c="dimmed" span>{DOES[list]}</Text>
            <Text size="sm" ff="monospace" span>{ruleInWords(rule)}</Text>
          </Group>
        ),
      })), ...(rules.length > MOST_RULES ? [{
        key: "more", label: <Text size="sm" c="dimmed">and {rules.length - MOST_RULES} more, in the mission's YAML below</Text>,
      }] : [])],
    });
  }
  if (analyses) {
    children.push({
      key: "analyses",
      label: (
        <Branch kind="analyses">
          <Text size="sm" span>checkpoints of</Text>
          <AnchorLink {...launchPage(analyses)} ff="monospace" size="sm">{analyses}</AnchorLink>
        </Branch>
      ),
    });
  }
  return {
    key: String(index), ariaLabel: `Recipe ${name}`, children,
    label: (
      <Group gap={6} align="baseline">
        <Text size="sm" c="dimmed" span>recipe</Text>
        <Text size="sm" fw={600} span>{name}</Text>
        <Text size="sm" c="dimmed" span>
          {made && ` · ${made.experiments === null ? "one experiment per checkpoint analysed" : plural(made.experiments, "experiment")}`}
        </Text>
      </Group>
    ),
  };
}

/** The recipes of the job `name` as one tree. */
export function JobTree({ name, job, experiments }: {
  name: string; job: Job;
  /** How many experiments each of its recipes makes, in their order. */
  experiments: RecipeExperiments[];
}) {
  return <StaticTree label={`Recipes of ${name}`} nodes={recipesOf(job).map((recipe, index) => recipeNode(recipe, index, experiments[index]))} />;
}
