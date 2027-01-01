/** Which combinations of a recipe's vary rows run: what each tick writes in the draft's `selection_rules`, and the
 * list of combinations shown as the bridge decides them (here a stand-in for it, by the same rules). */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { json } from "../../api/testing";
import { Combinations } from "./Combinations";
import {
  jobsOf, type Mission, type Recipe, recipesOf, type RuleList, ruleInWords, type SelectionRule, withCombination, withEveryCombination,
  withNoneChosen, withRuleRemoved,
} from "./draft";

afterEach(cleanup);

const LR = "optimizer:optimizer.kwargs.lr";
const BATCH = "data_manager:batch_size";
const SETTINGS = [LR, BATCH];
const VARY = [
  { component: "optimizer", path: "optimizer.kwargs.lr", values: [0.1, 0.01] },
  { component: "data_manager", path: "batch_size", values: [256, 512] },
];
const missionWith = (selection_rules?: unknown, vary: unknown = VARY): Mission =>
  ({ name: "m", jobs: { run: { recipes: [{ name: "r", vary, ...(selection_rules === undefined ? {} : { selection_rules }) }] } } }) as Mission;
const recipeOf = (mission: Mission): Recipe => recipesOf(jobsOf(mission)[0]![1])[0]!;
const rulesIn = (mission: Mission) => recipeOf(mission).selection_rules;
const of = (lr: number, batch: number): SelectionRule => ({ [LR]: lr, [BATCH]: batch });

describe("what a tick writes", () => {
  it("unticked, a combination has a rule to skip it; ticked again, the recipe has no rule", () => {
    const one = withCombination(missionWith(), "run", 0, of(0.1, 512), false, false);
    expect(rulesIn(one)).toEqual({ skip_combinations_with: [of(0.1, 512)] });
    const two = withCombination(one, "run", 0, of(0.01, 256), false, false);
    expect(rulesIn(two)).toEqual({ skip_combinations_with: [of(0.1, 512), of(0.01, 256)] });
    // Whatever order the rule's settings are written in.
    const back = withCombination(two, "run", 0, { [BATCH]: 512, [LR]: 0.1 }, true, false);
    expect(rulesIn(back)).toEqual({ skip_combinations_with: [of(0.01, 256)] });
    expect(recipeOf(withCombination(back, "run", 0, of(0.01, 256), true, false))).not.toHaveProperty("selection_rules");
  });

  it("choosing only some starts from none, and each tick selects its combination", () => {
    const none = withNoneChosen(missionWith({ skip_combinations_with: [of(0.1, 512), { [LR]: 0.01 }] }), "run", 0, SETTINGS);
    // What was unticked needs no rule now; a rule of more than one combination stays.
    expect(rulesIn(none)).toEqual({ select_only_with: [], skip_combinations_with: [{ [LR]: 0.01 }] });
    const ticked = withCombination(none, "run", 0, of(0.1, 256), true, false);
    expect(rulesIn(ticked)).toEqual({ select_only_with: [of(0.1, 256)], skip_combinations_with: [{ [LR]: 0.01 }] });
    expect(rulesIn(withCombination(ticked, "run", 0, of(0.1, 256), false, false)))
      .toEqual({ select_only_with: [], skip_combinations_with: [{ [LR]: 0.01 }] });
    expect(recipeOf(withEveryCombination(ticked, "run", 0))).not.toHaveProperty("selection_rules");
  });

  it("a combination another rule selects is skipped by a rule of its own, and that rule stays as written", () => {
    const written = missionWith({ select_only_with: [{ [LR]: 0.1 }] });
    const left = withCombination(written, "run", 0, of(0.1, 512), false, true);
    expect(rulesIn(left)).toEqual({ select_only_with: [{ [LR]: 0.1 }], skip_combinations_with: [of(0.1, 512)] });
    expect(rulesIn(withCombination(left, "run", 0, of(0.1, 512), true, true))).toEqual({ select_only_with: [{ [LR]: 0.1 }] });
  });

  it("a rule is removed by what it says, and its list with the last", () => {
    const written = missionWith({ select_only_with: [{ [LR]: 0.1 }], skip_combinations_with: [{ [BATCH]: 512 }, of(0.1, 256)] });
    const less = withRuleRemoved(written, "run", 0, "skip_combinations_with", { [BATCH]: 512 });
    expect(rulesIn(less)).toEqual({ select_only_with: [{ [LR]: 0.1 }], skip_combinations_with: [of(0.1, 256)] });
    expect(rulesIn(withRuleRemoved(less, "run", 0, "select_only_with", { [LR]: 0.1 }))).toEqual({ skip_combinations_with: [of(0.1, 256)] });
  });

  it("is said in words", () => {
    expect(ruleInWords(of(0.1, 512))).toBe("optimizer: optimizer.kwargs.lr = 0.1 and data_manager: batch_size = 512");
    expect(ruleInWords({ "session_config.rng_seed": 1, "param_groups[match=a:b].lr": "x" })).toBe("session_config.rng_seed = 1 and param_groups[match=a:b].lr = x");
  });
});

type Asked = { vary: { component?: string; path: string; values: unknown[] }[]; selection_rules: Record<RuleList, SelectionRule[]> | null };

/** The bridge's answer: every combination, by the rules as the framework reads them. */
function decided({ vary, selection_rules: rules }: Asked): Model<"VaryCombinationsView"> {
  const rows = vary.filter((row) => row.path && row.values.length);
  const settings = rows.map((row) => `${row.component}:${row.path}`);
  const only = rules?.select_only_with;
  const combinations = rows.reduce<unknown[][]>((made, row) => made.flatMap((values) => row.values.map((value) => [...values, value])), [[]])
    .map((values) => {
      const matches = (rule: SelectionRule) => Object.entries(rule).every(([setting, value]) => values[settings.indexOf(setting)] === value);
      const matched = (["select_only_with", "skip_combinations_with"] as const).flatMap((list) =>
        (rules?.[list] ?? []).flatMap((rule, index) => (matches(rule) ? [{ list, index }] : [])));
      const has = (list: RuleList) => matched.some((rule) => rule.list === list);
      return { values, rules: matched, runs: (!only || has("select_only_with")) && !has("skip_combinations_with") };
    });
  const problems = (["select_only_with", "skip_combinations_with"] as const).flatMap((list) => (rules?.[list] ?? []).flatMap((rule, index) =>
    Object.entries(rule).filter(([setting, value]) => !rows[settings.indexOf(setting)]?.values.includes(value)).map(([setting, value]) => ({
      message: `${setting} is never ${String(value)}`, kind: "invalid_value", location: { file: null, path: ["selection_rules", list, index] },
    }))));
  return { settings, total: combinations.length, running: combinations.filter((each) => each.runs).length, combinations, problems };
}

/** The list over a draft starting as `initial`; the draft as it is now. */
function draw(initial: Mission) {
  const now = { mission: initial, set: (_mission: Mission) => {} };
  const fetcher = (async (input: RequestInfo | URL) => json(decided(JSON.parse(await (input as Request).clone().text()) as Asked))) as typeof fetch;
  function Draft() {
    const [mission, setMission] = useState(initial);
    now.mission = mission;
    now.set = setMission;
    return <Combinations job="run" index={0} recipe={recipeOf(mission)} change={(step) => setMission(step)} />;
  }
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}><Draft /></BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return now;
}

const box = (lr: number, batch: number) => screen.getByRole<HTMLInputElement>("checkbox", { name: `Run ${ruleInWords(of(lr, batch))}` });

test("combinations are unticked, and only some chosen, counted as the bridge says", async () => {
  const now = draw(missionWith());
  fireEvent.click(await screen.findByRole("button", { name: /All 4 combinations run/ }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(4);
  fireEvent.click(box(0.1, 512));
  expect(await screen.findByRole("button", { name: /3 of 4 combinations run/ })).toBeTruthy();
  expect(box(0.1, 512).checked).toBe(false);
  expect(rulesIn(now.mission)).toEqual({ skip_combinations_with: [of(0.1, 512)] });
  fireEvent.click(box(0.1, 512));
  expect(await screen.findByRole("button", { name: /All 4 combinations run/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Choose only some" }));
  expect(await screen.findByText("Nothing would run: tick at least one combination.")).toBeTruthy();
  fireEvent.click(box(0.01, 256));
  expect(await screen.findByRole("button", { name: /1 of 4 combinations run/ })).toBeTruthy();
  expect(rulesIn(now.mission)).toEqual({ select_only_with: [of(0.01, 256)] });
  fireEvent.click(screen.getByRole("button", { name: "Run all" }));
  expect(await screen.findByRole("button", { name: /All 4 combinations run/ })).toBeTruthy();
  expect(rulesIn(now.mission)).toBeUndefined();
});

test("a rule written by hand says what it drops, and is only ever removed", async () => {
  const now = draw(missionWith({ skip_combinations_with: [{ [LR]: 0.1 }] }));
  fireEvent.click(await screen.findByRole("button", { name: /2 of 4 combinations run/ }));
  expect(box(0.1, 256).disabled).toBe(true);
  expect(screen.getAllByText("skipped by the rule optimizer: optimizer.kwargs.lr = 0.1")).toHaveLength(2);
  // Another combination unticked: a rule of its own, beside it.
  fireEvent.click(box(0.01, 512));
  await screen.findByRole("button", { name: /1 of 4 combinations run/ });
  expect(rulesIn(now.mission)).toEqual({ skip_combinations_with: [{ [LR]: 0.1 }, of(0.01, 512)] });
  const rules = within(screen.getByRole("list", { name: "Rules of recipe 1 in run" }));
  expect(rules.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(rules.getByRole("button", { name: "Remove the rule: Skips optimizer: optimizer.kwargs.lr = 0.1" }));
  expect(await screen.findByRole("button", { name: /3 of 4 combinations run/ })).toBeTruthy();
  expect(rulesIn(now.mission)).toEqual({ skip_combinations_with: [of(0.01, 512)] });
});

test("a rule its vary row no longer fits stays and says so, until it is removed", async () => {
  const now = draw(missionWith({ skip_combinations_with: [of(0.1, 512)] }));
  await screen.findByRole("button", { name: /3 of 4 combinations run/ });
  const vary = [VARY[0], { ...VARY[1], values: [256, 1024] }];
  now.set(missionWith(rulesIn(now.mission), vary));
  expect(await screen.findByText(`${BATCH} is never 512`)).toBeTruthy();
  expect(rulesIn(now.mission)).toEqual({ skip_combinations_with: [of(0.1, 512)] });
  fireEvent.click(screen.getByRole("button", { name: `Remove the rule: Skips ${ruleInWords(of(0.1, 512))}` }));
  await waitFor(() => expect(screen.queryByText(`${BATCH} is never 512`)).toBeNull());
  expect(rulesIn(now.mission)).toBeUndefined();
});

test("nothing is ticked while a vary row has no value yet, nor asked where there is nothing to choose", async () => {
  draw(missionWith(undefined, [...VARY, { path: "", values: [] }]));
  fireEvent.click(await screen.findByRole("button", { name: /All 4 combinations run/ }));
  expect(box(0.1, 256).disabled).toBe(true);
  expect(screen.getByText("Give every vary row a setting and values first, then choose.")).toBeTruthy();
  cleanup();
  draw(missionWith(undefined, [{ ...VARY[0], values: [0.1] }]));
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByRole("button")).toBeNull();
});
