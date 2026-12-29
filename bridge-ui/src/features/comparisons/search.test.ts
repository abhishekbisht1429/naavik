import { expect, test } from "vitest";

import { comparisonSearch, comparisonQuery, hasSources } from "./search";
import { fieldHeader, groupCell, statsText } from "./tables";
import { ApiError } from "../../api/client";
import { missionsToFetch } from "./search";

test("an address's comparison keeps its sources, metrics and options, and drops the rest", () => {
  expect(comparisonSearch({ mission: ["sweep-1", " sweep-1 ", ""], run: "4f2a", metric: "loss:min", other: 1 })).toEqual({
    mission: ["sweep-1"], run: ["4f2a"], metric: ["loss:min"], seed_groups: true,
  });
  expect(comparisonSearch({ seed_groups: "0", last_n: "10" })).toEqual({ mission: [], run: [], metric: [], seed_groups: false, last_n: 10 });
  expect(comparisonSearch({ seed_groups: false, last_n: -2 }).last_n).toBeUndefined();
  expect(comparisonSearch({ last_n: "1.5", mission: [3] })).toEqual({ mission: [], run: [], metric: [], seed_groups: true });
});

test("a comparison asks the bridge for its sources and options", () => {
  const search = comparisonSearch({ mission: "a", last_n: 5, seed_groups: false });
  expect(hasSources(search)).toBe(true);
  expect(hasSources(comparisonSearch({}))).toBe(false);
  expect(comparisonQuery(search)).toEqual({ mission: ["a"], run: [], metric: [], seed_groups: false, last_n: 5 });
  expect(comparisonQuery(comparisonSearch({}))).not.toHaveProperty("last_n");
});

test("a metric's fields and a group's stats read as people read them", () => {
  expect(fieldHeader("loss", "best", null)).toBe("loss best");
  expect(fieldHeader("loss", "mean_last_n", 10)).toBe("loss mean10");
  const stats = { mean: 0.5123456, std: 0.03, min: 0.4, max: 0.6, n: 3, nonfinite: 0, missing: 0 };
  expect(statsText(stats)).toBe("0.512346 ± 0.03 (n=3)");
  expect(statsText({ ...stats, std: null, n: 1, missing: 1, nonfinite: 1 })).toBe("0.512346 (n=1, 2 without)");
  expect(statsText({ ...stats, mean: null })).toBe("");
  expect(statsText(undefined)).toBe("");
});

test("the missions to fetch are those a not_fetched refusal locates in the request", () => {
  const problem = (path: (string | number)[]) => ({ kind: "missing_reference", message: "m", location: { file: null, path } });
  const refusal = (code: string, problems: ReturnType<typeof problem>[]) =>
    new ApiError(409, { code, message: "m", problems });
  const missions = ["a", "b", "c"];
  expect(missionsToFetch(refusal("not_fetched", [problem(["mission", 2]), problem(["mission", 0])]), missions)).toEqual(["c", "a"]);
  expect(missionsToFetch(refusal("invalid", [problem(["mission", 0])]), missions)).toEqual([]);
  expect(missionsToFetch(refusal("not_fetched", [problem(["mission", 9]), problem(["run", 0])]), missions)).toEqual([]);
  expect(missionsToFetch(null, missions)).toEqual([]);
});

test("experiments picked are compared alone, beside the whole of the other missions", () => {
  const one = comparisonSearch({ mission: "a", experiment: ["a/run/x/000", "z/run/x/000"] });
  expect(one.experiment).toEqual(["a/run/x/000"]);                     // of a mission not compared: dropped
  expect(comparisonQuery(one).include).toEqual(["run/x/000", "run/x/000/session_*"]);
  const two = comparisonSearch({ mission: ["a", "b"], experiment: "a/run/x/000" });
  expect(comparisonQuery(two).include).toEqual(["a/run/x/000", "a/run/x/000/session_*", "b/*"]);
  expect(comparisonQuery(comparisonSearch({ mission: "a" }))).not.toHaveProperty("include");
  expect(comparisonSearch({ mission: "a", run: "r", experiment: "a/x" }).experiment).toBeUndefined();
});

test("a group's cell says each value where its members do not agree", () => {
  const row = { name: "G1", hyperparameters: { lr: 0.1, note: "varies" }, members: ["a", "b"], seeds: ["1", "2"], stats: [],
    varies: { note: ["first", "second"] } };
  expect(groupCell(row, "lr")).toBe("0.1");
  expect(groupCell(row, "note")).toBe("first · second");
});
