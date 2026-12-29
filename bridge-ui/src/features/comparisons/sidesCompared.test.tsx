import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import { routeTree } from "../../app/router";
import { FIRST, overviewAnswer, SECOND } from "./overview/overviewTesting";
import type { Sides } from "./sides";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

/** The two launches of the test overview (configurations A0, A1 and B0, B1; keys `train-0` to `train-3`) as picked. */
const OVERVIEW = { ...overviewAnswer(), file: null, targets: [`launch:${FIRST}`, `launch:${SECOND}`] };

const verdict = (difference: number, better: number | null, cautions: string[] = []) => ({
  verdict: better === null ? "about" : "better", difference, noise: 0.002, step: null, better, margin: 0.0049, cautions,
});

function sideOf(name: string, launch: string, cells: number[], best: number) {
  return {
    name, picks: [], experiments: cells.flatMap((cell) => [`experiment:${launch}/r${cell}/000`, `experiment:${launch}/r${cell}/001`]),
    elsewhere: [], unplaced: [], runs: "training", shape: cells.length > 1 ? "set" : "point", cells, files: [], best, low: null, high: null, not_here: [],
  };
}

const cellOf = (key: number, launch: string, mean: number) => ({
  configuration: `train-${key}`, experiments: [`experiment:${launch}/c${key}/000`, `experiment:${launch}/c${key}/001`], score: { mean, std: 0.002, n: 2 },
});

const FACTS = [
  { component: "optimizer", path: ["optimizer", "kwargs", "lr"], address: "optimizer: optimizer.kwargs.lr" },
  { component: "fine_tuned_model", path: ["frozen"], address: "fine_tuned_model: frozen" },
];

const value = (given: unknown, file: string) => ({
  value: given, present: true, default: false, origin: { kind: "session", file, at: null, as_written: null }, node: `file:${file}`,
});

/** The second launch against the first, pair by pair: each pair differs in `frozen` alone; the second clearly ahead
 * in one (B1 over A1), about equal in the other. */
function matchedAnswer(baseline = 0): Sides {
  const matched = {
    pairs: [[0, 2], [1, 3]], facts: [1], verdicts: [verdict(0.001, null, ["code"]), verdict(0.02, 3, ["code"])], of: 2, ahead: 2, clear: 1, behind: 0,
    gain: 0.012, unmatched: [[], []],
  };
  const read = {
    related: { kind: "side_by_side", common: [], stages: [], shared: ["file:missions/sweep.yaml"] }, reading: "matched", verdict: null, matched,
    within: null, reason: null, apart: [1], mixed: [0],
  };
  return {
    warnings: [], outcome: { tag: "val/acc", reading: "mean_last_n", higher_is_better: true, last_n: 5 }, tags: ["val/acc"],
    sides: [sideOf(FIRST, FIRST, [0, 1], 1), sideOf(SECOND, SECOND, [2, 3], 3)], baseline, upto: null,
    cells: [cellOf(0, FIRST, 0.7), cellOf(1, FIRST, 0.73), cellOf(2, SECOND, 0.701), cellOf(3, SECOND, 0.75)],
    facts: FACTS, starts: [],
    differences: [
      { fact: 0, kind: "inside", values: [[value(0.001, "configs/train.yaml"), value(0.0003, "missions/sweep.yaml")], [value(0.001, "configs/attn.yaml")]], groups: [[0], [1]], lacking: [] },
      { fact: 1, kind: "between", values: [[value([], "configs/train.yaml")], [value(["head.*"], "configs/attn.yaml")]], groups: [[0], [1]], lacking: [] },
    ],
    components: [], against: baseline === 0 ? [null, read] : [read, null], shared: [], problems: ["defaults are not filled in"],
  };
}

function renderAt(path: string, sides: (url: URL) => Sides | undefined) {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/missions") return json({ items: [], next_cursor: null, unreachable_hosts: [], warnings: [] });
    if (url.pathname === "/api/v1/missions/overview") return json(OVERVIEW);
    if (url.pathname === "/api/v1/comparisons/sides") {
      const answer = sides(url);
      return answer ? json(answer) : undefined;
    }
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  const asked = () => bridge.asked.filter((url) => url.pathname === "/api/v1/comparisons/sides");
  return { ...bridge, router, asked };
}

const TWO = `/comparisons?mission=${FIRST}&mission=${SECOND}&lens=overview`;

test("two launches picked are two sides on the one ring: each line says its side, the ring wears their colours and joins the pairs, the verdict reads the second against the first", async () => {
  const { asked } = renderAt(TWO, () => matchedAnswer());

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  const first = within(await frame.findByRole("listitem", { name: "Side #1" }));
  const second = within(frame.getByRole("listitem", { name: "Side #2" }));
  expect(first.getByText(new RegExp(`launch ${FIRST} · 4 runs of 2 configurations · best 0.730`))).toBeTruthy();
  expect(first.getByLabelText("How it reads").textContent).toBe("baseline");
  expect(second.getByLabelText("How it reads").textContent).toBe("1 setting apart · ahead in 2 of 2 · clearly in 1 · median +0.012");
  expect(frame.getByText(/scored by val\/acc · mean of last 5 · higher is better/)).toBeTruthy();
  expect(frame.getByText("1 note on what is compared")).toBeTruthy();

  // Asked as picked, scored as the ring is.
  const query = asked()[0]!.searchParams;
  expect(query.getAll("side")).toEqual([`${FIRST}=launch:${FIRST}`, `${SECOND}=launch:${SECOND}`]);
  expect([query.get("metric"), query.get("reading"), query.get("baseline")]).toEqual(["val/acc:max", "mean_last_n", null]);

  // On the ring: each dot wears its side; each matched pair is joined, gold where the second is clearly ahead.
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  expect(within(ring.getByRole("button", { name: /^A0 / })).getByLabelText("Of #1")).toBeTruthy();
  expect(within(ring.getByRole("button", { name: /^B1 / })).getByLabelText("Of #2")).toBeTruthy();
  expect(ring.getByLabelText("Pair A0 – B0").hasAttribute("data-ahead")).toBe(false);
  expect(ring.getByLabelText("Pair A1 – B1").hasAttribute("data-ahead")).toBe(true);
  expect(within(screen.getByLabelText("The sides on the ring")).getByText("#1 (baseline)")).toBeTruthy();

  // Beside it: the verdict, in the prompt's words; and the configuration selected, as ever.
  const verdictPanel = within(screen.getByRole("region", { name: "The verdict of the sides" }));
  expect(verdictPanel.getByLabelText("Which is read against which").textContent).toBe("#2 against #1 (baseline)");
  expect(verdictPanel.getByLabelText("How they are related").textContent).toBe(
    "#2 and #1 are side by side under missions/sweep.yaml. No one setting sets them apart: optimizer: optimizer.kwargs.lr varies inside a side; "
    + "fine_tuned_model: frozen differs between them.");
  expect(verdictPanel.getByLabelText("How the pairs went").textContent).toBe(
    "2 pairs of configurations, each differing in fine_tuned_model: frozen alone: #2 ahead in 2 of 2, past the noise in 1; #1 ahead past the noise in 0; "
    + "0.012 better (median).");
  const pairs = within(verdictPanel.getByLabelText("The pairs")).getAllByRole("button");
  expect(pairs.map((pair) => pair.textContent)).toEqual([
    "A0 | B00.700 → 0.701about equal: 0.001 ±0.002 apart, within the 0.005 its noise allows",
    "A1 | B10.730 → 0.750B1 better by 0.020 ±0.002, past the 0.005 its noise allows",
  ]);
  expect(within(verdictPanel.getByLabelText("What else may explain it")).getAllByRole("listitem").map((item) => item.textContent))
    .toEqual(["their runs are of different code (more than one commit)"]);
  const differs = verdictPanel.getByLabelText("What differs").textContent!;
  expect(differs).toContain("optimizer: optimizer.kwargs.lr · varies inside a side");
  expect(differs).toContain("#11e-3 [session: configs/train.yaml]; 3e-4 [session: missions/sweep.yaml]");
  expect(differs).toContain('#2["head.*"] [session: configs/attn.yaml]');
  expect(screen.getByRole("region", { name: "The selected configuration" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Launch history" })).toBeTruthy();

  // A pair clicked selects its configuration on the ring.
  fireEvent.click(pairs[0]!);
  await waitFor(() => expect(ring.getByRole("button", { name: /^B0 / }).getAttribute("aria-pressed")).toBe("true"));
});

test("a side's line makes it the baseline: the address keeps it and the bridge is asked against it", async () => {
  const { asked, router } = renderAt(TWO, (url) => matchedAnswer(url.searchParams.get("baseline") === SECOND ? 1 : 0));

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  const second = within(await frame.findByRole("listitem", { name: "Side #2" }));
  fireEvent.click(await second.findByRole("button", { name: "make baseline" }));

  await waitFor(() => expect(router.state.location.search).toMatchObject({ baseline: SECOND }));
  await waitFor(() => expect(asked().at(-1)!.searchParams.get("baseline")).toBe(SECOND));
  await waitFor(() => expect(within(frame.getByRole("listitem", { name: "Side #2" })).getByLabelText("How it reads").textContent).toBe("baseline"));
  expect(within(screen.getByRole("region", { name: "The verdict of the sides" })).getByLabelText("Which is read against which").textContent)
    .toBe("#1 against #2 (baseline)");
});

/** One launch alone, then its two configurations as a side each: the second ahead of the first. */
function oneOrSplit(url: URL): Sides {
  const whole = matchedAnswer();
  const asked = url.searchParams.getAll("side");
  if (asked.length === 1) return { ...whole, sides: [whole.sides[0]!], cells: whole.cells.slice(0, 2), against: [null], differences: [] };
  const names = asked.map((side) => side.slice(0, side.indexOf("=")));
  return {
    ...whole, sides: [sideOf(names[0]!, FIRST, [0], 0), sideOf(names[1]!, FIRST, [1], 1)], cells: whole.cells.slice(0, 2), differences: [],
    against: [null, {
      related: { kind: "side_by_side", common: [], stages: [], shared: [`launch:${FIRST}`] }, reading: "pair", verdict: verdict(0.03, 1), matched: null,
      within: null, reason: null, apart: [0], mixed: [],
    }],
  };
}

test("one side picked is overviewed as ever; split, its configurations are sides compared with each other", async () => {
  const { asked, router } = renderAt(`/comparisons?mission=${FIRST}&lens=overview`, oneOrSplit);

  const offer = within(await screen.findByLabelText("Compare its configurations"));
  expect(screen.queryByRole("region", { name: "What is compared" })).toBeNull();
  expect(screen.queryByRole("region", { name: "The verdict of the sides" })).toBeNull();
  expect(screen.queryByLabelText("The sides on the ring")).toBeNull();
  fireEvent.click(offer.getByRole("button", { name: "compare them with each other" }));

  await waitFor(() => expect(router.state.location.search).toMatchObject({ split: [FIRST] }));
  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  expect(await frame.findByRole("listitem", { name: "Side A0" })).toBeTruthy();
  // Each configuration's runs, as the answer for the whole side named them.
  expect(asked().at(-1)!.searchParams.getAll("side")).toEqual([
    `${FIRST}~train-0=experiment:${FIRST}/c0/000,experiment:${FIRST}/c0/001`, `${FIRST}~train-1=experiment:${FIRST}/c1/000,experiment:${FIRST}/c1/001`,
  ]);
  expect(within(frame.getByRole("listitem", { name: "Side A1" })).getByLabelText("How it reads").textContent).toBe("1 setting apart · ahead by 0.030");
  const verdictPanel = within(screen.getByRole("region", { name: "The verdict of the sides" }));
  expect(verdictPanel.getByLabelText("How they are related").textContent)
    .toBe("A1 and A0 are side by side under the launch #1. They differ in optimizer: optimizer.kwargs.lr alone.");
  expect(verdictPanel.getByLabelText("The verdict between them").textContent).toBe("A1 better by 0.030 ±0.002, past the 0.005 its noise allows");
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  expect(ring.getByLabelText("Pair A0 – A1").hasAttribute("data-ahead")).toBe(true);

  // Its configurations as one side again: the overview as it was.
  fireEvent.click(frame.getByRole("button", { name: "one side again" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "What is compared" })).toBeNull());
  expect("split" in router.state.location.search).toBe(false);
});

test("sides the bridge cannot read leave the overview as it is, and say so", async () => {
  renderAt(TWO, () => undefined);

  const frame = within(await screen.findByRole("region", { name: "What is compared" }));
  expect((await frame.findByRole("alert")).textContent).toMatch(/^The sides cannot be read: /);
  expect(screen.getByRole("region", { name: "Configurations" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "The selected configuration" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "The verdict of the sides" })).toBeNull();
});

test("where sides are compared the verdict's header folds the panels beside the ring: the strip says the side read and how", async () => {
  renderAt(TWO, () => matchedAnswer());

  const verdictPanel = within(await screen.findByRole("region", { name: "The verdict of the sides" }));
  // One control for the two panels: on the verdict, not on the selected configuration under it.
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).queryByRole("button", { name: "Fold this panel" })).toBeNull();
  fireEvent.click(verdictPanel.getByRole("button", { name: "Fold this panel" }));

  const strip = await screen.findByRole("button", { name: "Open the panel: #2 against #1 · 1 setting apart · ahead in 2 of 2 · clearly in 1 · median +0.012" });
  expect(screen.queryByRole("region", { name: "The verdict of the sides" })).toBeNull();
  expect(screen.queryByRole("region", { name: "The selected configuration" })).toBeNull();
  // The ring keeps the sides while the panels are folded.
  expect(within(screen.getByRole("img", { name: "Configurations on the mission ring" })).getByLabelText("Pair A1 – B1")).toBeTruthy();

  fireEvent.click(strip);
  expect(await screen.findByRole("region", { name: "The verdict of the sides" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "The selected configuration" })).toBeTruthy();
});
