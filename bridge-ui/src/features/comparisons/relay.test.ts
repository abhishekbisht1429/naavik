import { expect, test } from "vitest";

import type { Curves } from "../../api/presentation";
import type { Overview } from "./overview/overview";
import { afterBeforeSays, relayed, relayStart } from "./relay";

const bucket = (start: number, value = 1) => ({
  start, count: 1, nonfinite: 0, mean: value, low: value, low_iteration: start, high: value, high_iteration: start,
  first_value: value, first_value_iteration: start, last_value: value, last_value_iteration: start,
});
const band = (start: number) => ({ start, seeds: 2, missing: 0, mean: 1, deviation: 0.1, lowest_mean: 0.9, highest_mean: 1.1, low: 0.8, high: 1.2 });
const line = (session: string, group: string, starts: number[]) => ({ session_id: session, group, values: starts.length, nonfinite: 0, buckets: starts.map((start) => bucket(start)), removed: [] });

/** The base ran to 1000; the fine-tune counts its own iterations from 0. */
const CURVES: Curves = {
  quantity: "val/acc", bucket_width: 1, first_iteration: null, last_iteration: null, notes: [], cursor: "c",
  lines: [line("base/a", "G1", [0, 500, 1000]), line("tune/a", "G2", [0, 200]), line("tune/b", "G2", [100])],
  bands: [{ group: "G1", members: 1, buckets: [band(0), band(1000)], removed: [] }, { group: "G2", members: 2, buckets: [band(0), band(200)], removed: [] }],
};
const isLater = (session: string) => session.startsWith("tune/");
const starts = (curves: Curves) => curves.lines.map((each) => each.buckets.map((item) => item.start));

test("the later course starts where it was trained from: its lines and its band moved there, the earlier one's left", () => {
  const relay = relayed(CURVES, isLater, 800);
  expect([relay.at, relay.known]).toEqual([800, true]);
  expect(starts(relay.curves)).toEqual([[0, 500, 1000], [800, 1000], [900]]);
  expect(relay.curves.lines[1]!.buckets[1]).toMatchObject({ start: 1000, first_value_iteration: 1000, last_value_iteration: 1000, low_iteration: 1000, high_iteration: 1000 });
  expect(relay.curves.bands.map((each) => each.buckets.map((item) => item.start))).toEqual([[0, 1000], [800, 1000]]);
});

test("where it started is not known: the later course is put after the earlier one's last point", () => {
  const relay = relayed(CURVES, isLater, null);
  expect([relay.at, relay.known]).toEqual([1000, false]);
  expect(starts(relay.curves)).toEqual([[0, 500, 1000], [1000, 1200], [1100]]);
});

test("a later course that counts its iterations on from where it started is left where it is", () => {
  const counting: Curves = { ...CURVES, lines: [CURVES.lines[0]!, line("tune/a", "G2", [800, 1200])], bands: [] };
  expect(starts(relayed(counting, isLater, 800).curves)).toEqual([[0, 500, 1000], [800, 1200]]);
  // Not known, and it starts after the earlier one's last point already.
  const after: Curves = { ...CURVES, lines: [CURVES.lines[0]!, line("tune/a", "G2", [1001, 1200])], bands: [] };
  expect(starts(relayed(after, isLater, null).curves)).toEqual([[0, 500, 1000], [1001, 1200]]);
});

test("with only one of the two courses drawn nothing is moved", () => {
  const one: Curves = { ...CURVES, lines: [CURVES.lines[0]!], bands: [] };
  expect(relayed(one, isLater, 800)).toEqual({ curves: one, at: null, known: true });
});

test("the start is the iteration of the earlier launch's checkpoint the later configurations name", () => {
  const value = (source: { launch: string; iteration: number | null } | null) => ({ value: "p", present: true, default: false, origin: null,
    source: source && { ...source, experiment: "e", checkpoint: "c" } });
  const facts = (values: ReturnType<typeof value>[]) => ({ facts: [{ values }] }) as unknown as Pick<Overview, "facts">;
  const earlier = new Set(["base"]);
  expect(relayStart(facts([value(null), value({ launch: "base", iteration: 1000 })]), [1], earlier)).toBe(1000);
  // A checkpoint of another launch, a configuration of the earlier side, a folder that says no iteration: not it.
  expect(relayStart(facts([value(null), value({ launch: "other", iteration: 1000 })]), [1], earlier)).toBeNull();
  expect(relayStart(facts([value({ launch: "base", iteration: 5 }), value(null)]), [1], earlier)).toBeNull();
  expect(relayStart(facts([value(null), value({ launch: "base", iteration: null })]), [1], earlier)).toBeNull();
  // Several starts among the later configurations: no one start.
  expect(relayStart(facts([value({ launch: "base", iteration: 1000 }), value({ launch: "base", iteration: 2000 })]), [0, 1], earlier)).toBeNull();
});

test("what the two came to is said in a line: after, before, the difference, and whether it is past the noise", () => {
  const format = (value: number) => value.toFixed(3);
  expect(afterBeforeSays(0.641, 0.618, "better", format)).toBe("after 0.641 · before 0.618 · +0.023 past the noise");
  expect(afterBeforeSays(0.61, 0.618, "about", format)).toBe("after 0.610 · before 0.618 · −0.008 within the noise");
  expect(afterBeforeSays(0.641, 0.618, "one_run", format)).toBe("after 0.641 · before 0.618 · +0.023 · one run each: no noise to judge by");
  expect(afterBeforeSays(0.641, 0.618, undefined, format, ["after (its best)", "before"])).toBe("after (its best) 0.641 · before 0.618 · +0.023");
  expect(afterBeforeSays(null, 0.618, "unknown", format)).toBe("after: no score · before 0.618");
});
