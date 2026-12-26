import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { json } from "../../api/testing";
import { type Sides, SIDES_IN_ADDRESS, sidesAskedLong } from "./sides";
import { against, cellOf, comparisonsPath, FIRST, renderComparisons, SECOND, sideOf, sidesAnswer, verdict } from "./sidesTesting";

afterEach(cleanup);

const TWO = comparisonsPath({ mission: [FIRST, SECOND], lens: "overview" });

/** The second launch against the first, pair by pair: the second clearly ahead in one (B1 over A1), about equal in
 * the other. */
function matchedAnswer(): Sides {
  return sidesAnswer({
    sides: [sideOf(FIRST, FIRST, [0, 1], 1), sideOf(SECOND, SECOND, [2, 3], 3)],
    cells: [cellOf(0, FIRST, 0.7), cellOf(1, FIRST, 0.73), cellOf(2, SECOND, 0.701), cellOf(3, SECOND, 0.75)],
    against: [null, against("matched", {
      matched: { pairs: [[0, 2], [1, 3]], facts: [1], verdicts: [verdict(0.001, null), verdict(0.02, 3)], of: 2, ahead: 2, clear: 1, behind: 0, gain: 0.012, unmatched: [[], []] },
      apart: [1],
    })],
  });
}

/** One configuration of the first launch against one of the second. */
function pairAnswer(): Sides {
  return sidesAnswer({
    sides: [sideOf("base", FIRST, [0], 0), sideOf("tuned", SECOND, [1], 1)], cells: [cellOf(1, FIRST, 0.73), cellOf(3, SECOND, 0.75)],
    against: [null, against("pair", { verdict: verdict(0.02, 1), apart: [1] })],
  });
}

const PAIR = comparisonsPath({
  sides: [{ name: "base", targets: [`experiment:${FIRST}/c1/000`] }, { name: "tuned", targets: [`experiment:${SECOND}/c3/000`] }], lens: "overview",
});

const bucket = (start: number, value: number) => ({
  start, count: 1, nonfinite: 0, mean: value, low: value, low_iteration: start, high: value, high_iteration: start,
  first_value: value, first_value_iteration: start, last_value: value, last_value_iteration: start,
});

/** Curves of A1's runs and of B1's. */
const CURVES = {
  reset: true, lines: [], bands: [], notes: [], cursor: "c1",
  curves: {
    quantity: "val/acc", bucket_width: 1, first_iteration: null, last_iteration: null, cursor: "c1", notes: [], bands: [],
    lines: [
      { session_id: `${FIRST}/c1/000`, group: "G1", values: 2, nonfinite: 0, removed: [], buckets: [bucket(0, 0.4), bucket(500, 0.73)] },
      { session_id: `${SECOND}/c3/000`, group: "G2", values: 2, nonfinite: 0, removed: [], buckets: [bucket(0, 0.5), bucket(500, 0.75)] },
    ],
  },
};
const curvesAnswer = (url: URL) => (url.pathname === "/api/v1/presentation/curves" ? json(CURVES) : undefined);
/** What the curves of two launches' runs were asked by. */
const bothAsked = (asked: URL[]) => asked.filter((url) => url.pathname === "/api/v1/presentation/curves" && url.searchParams.getAll("mission").length === 2);

// -- the sides on the tree ----------------------------------------------------------------------

test("as a tree, each configuration wears the colours of the sides with runs of it, as on the ring; the key says where the pairs are joined", async () => {
  renderComparisons(TWO, () => matchedAnswer());

  // On the ring first (the pairs' joins are there).
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  expect(await ring.findByLabelText("Pair A1 – B1")).toBeTruthy();
  expect(screen.getByLabelText("The sides on the ring").textContent).toMatch(/a dot wears the colours of the sides with runs of it · a pair compared is joined: gold where #2 is clearly ahead$/);

  fireEvent.click(screen.getByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  for (const [name, side] of [["A0", "#1"], ["A1", "#1"], ["B0", "#2"], ["B1", "#2"]] as const) {
    expect(within(tree.getByRole("button", { name: new RegExp(`^${name} `) })).getByLabelText(`Of ${side}`).getAttribute("stroke")).toBeTruthy();
  }
  // Each side's band in its own colour.
  expect(within(tree.getByRole("button", { name: /^A0 / })).getByLabelText("Of #1").getAttribute("stroke"))
    .not.toBe(within(tree.getByRole("button", { name: /^B0 / })).getByLabelText("Of #2").getAttribute("stroke"));
  expect(tree.queryByLabelText(/^Pair /)).toBeNull();
  const key = within(screen.getByLabelText("The sides on the ring"));
  expect(key.getByText("#1 (baseline)")).toBeTruthy();
  expect(key.getByText("a configuration wears the colours of the sides with runs of it · the pairs compared are joined on the Graph")).toBeTruthy();
  // The verdict stays beside it.
  expect(screen.getByRole("region", { name: "The verdict of the sides" })).toBeTruthy();
});

test("a tree with no sides compared wears no side's colour", async () => {
  renderComparisons(comparisonsPath({ mission: [FIRST], lens: "overview" }), () => undefined);
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  expect(tree.getByRole("button", { name: /^A0 / })).toBeTruthy();
  expect(tree.queryByLabelText(/^Of /)).toBeNull();
  expect(screen.queryByLabelText("The sides on the ring")).toBeNull();
});

// -- the two of a verdict over training ---------------------------------------------------------

test("a verdict between two configurations draws both over training on one chart, each called by its side", async () => {
  const { asked } = renderComparisons(PAIR, () => pairAnswer(), { answer: curvesAnswer });

  const panel = within(await screen.findByRole("region", { name: "The verdict of the sides" }));
  expect(panel.getByLabelText("The verdict between them").textContent).toBe("B1 better by 0.020 ±0.002, past the 0.005 its noise allows");
  expect(await panel.findByRole("figure", { name: "val/acc of base A1 and tuned B1" })).toBeTruthy();
  expect(panel.getByText("val/acc of both over training")).toBeTruthy();
  // The curves asked are of the two configurations' runs.
  const curves = bothAsked(asked)[0]!.searchParams;
  expect([curves.get("quantity"), curves.getAll("mission")]).toEqual(["val/acc", [FIRST, SECOND]]);
  expect(curves.getAll("include")).toEqual([`${FIRST}/c1/000`, `${FIRST}/c1/000/session_*`, `${FIRST}/c1/001`, `${FIRST}/c1/001/session_*`,
    `${SECOND}/c3/000`, `${SECOND}/c3/000/session_*`, `${SECOND}/c3/001`, `${SECOND}/c3/001/session_*`]);
});

test("of matched pairs, the pair picked is drawn over training; none until one is picked, and picked again it is let go", async () => {
  const { asked } = renderComparisons(TWO, () => matchedAnswer(), { answer: curvesAnswer });

  const panel = within(await screen.findByRole("region", { name: "The verdict of the sides" }));
  const rows = within(panel.getByLabelText("The pairs")).getAllByRole("button");
  expect(rows.map((row) => row.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
  expect(panel.queryByLabelText("val/acc over training")).toBeNull();
  expect(bothAsked(asked)).toHaveLength(0);

  // The second pair picked: it is selected on the ring as before, and its two are drawn.
  fireEvent.click(rows[1]!);
  expect(await panel.findByRole("figure", { name: "val/acc of #1 A1 and #2 B1" })).toBeTruthy();
  expect(rows.map((row) => row.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  await waitFor(() => expect(ring.getByRole("button", { name: /^B1 / }).getAttribute("aria-pressed")).toBe("true"));
  expect(bothAsked(asked)[0]!.searchParams.getAll("include")).toEqual([`${FIRST}/c1/000`, `${FIRST}/c1/000/session_*`, `${FIRST}/c1/001`,
    `${FIRST}/c1/001/session_*`, `${SECOND}/c3/000`, `${SECOND}/c3/000/session_*`, `${SECOND}/c3/001`, `${SECOND}/c3/001/session_*`]);

  fireEvent.click(rows[1]!);
  await waitFor(() => expect(panel.queryByLabelText("val/acc over training")).toBeNull());
  expect(rows.map((row) => row.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
});

// -- sides too long for an address --------------------------------------------------------------

test("sides are too long for an address past its bound, however many they are", () => {
  const side = (name: string, experiments: number) => `${name}=${Array.from({ length: experiments }, (_, index) => `experiment:${FIRST}/probes/sweep/${String(index).padStart(3, "0")}`).join(",")}`;
  expect(sidesAskedLong({ side: [] })).toBe(false);
  expect(sidesAskedLong({ side: [`${FIRST}=launch:${FIRST}`, `${SECOND}=launch:${SECOND}`] })).toBe(false);
  expect(sidesAskedLong({ side: [side("a", 4), side("b", 4)] })).toBe(false);
  expect(sidesAskedLong({ side: [side("a", 40)] })).toBe(true);
  // Many short sides (one split into its configurations) come to as much.
  expect(sidesAskedLong({ side: Array.from({ length: 30 }, (_, index) => side(`a~${index}`, 2)) })).toBe(true);
  expect(sidesAskedLong({ side: ["x".repeat(SIDES_IN_ADDRESS - "&side=".length)] })).toBe(false);
  expect(sidesAskedLong({ side: ["x".repeat(SIDES_IN_ADDRESS - "&side=".length + 1)] })).toBe(true);
});

test("sides of many experiments are asked in the request's body, not its address; few are asked in the address", async () => {
  const many = (launch: string) => Array.from({ length: 40 }, (_, index) => `experiment:${launch}/probes/sweep/${String(index).padStart(3, "0")}`);
  const long = comparisonsPath({ sides: [{ name: "base", targets: many(FIRST) }, { name: "tuned", targets: many(SECOND) }], baseline: "tuned", lens: "overview" });
  const { sent, askedSides } = renderComparisons(long, () => ({ ...pairAnswer(), baseline: 1, against: [pairAnswer().against[1]!, null] }));

  const panel = within(await screen.findByRole("region", { name: "The verdict of the sides" }));
  expect(panel.getByLabelText("Which is read against which").textContent).toBe("base against tuned (baseline)");
  const requests = sent.filter((each) => each.url.pathname === "/api/v1/comparisons/sides");
  expect(requests.map((each) => [each.method, each.url.search])).toEqual([["POST", ""]]);
  // What is asked is the same: the sides as picked, the baseline, scored as the ring is.
  expect(requests[0]!.body).toEqual({
    side: [`base=${many(FIRST).join(",")}`, `tuned=${many(SECOND).join(",")}`], baseline: "tuned", metric: "val/acc:max", reading: "mean_last_n",
  });
  expect(askedSides()).toEqual([{ side: [`base=${many(FIRST).join(",")}`, `tuned=${many(SECOND).join(",")}`], baseline: "tuned" }]);

  cleanup();
  const few = renderComparisons(PAIR, () => pairAnswer());
  await screen.findByRole("region", { name: "The verdict of the sides" });
  expect(few.sent.filter((each) => each.url.pathname === "/api/v1/comparisons/sides").map((each) => each.method)).toEqual(["GET"]);
});
