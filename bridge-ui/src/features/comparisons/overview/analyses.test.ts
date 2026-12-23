import { expect, test } from "vitest";

import {
  alongCheckpoints, askingEntry, bestByAnalysis, entryText, iterationSpan, launchReads, namesText, ordinal, ownText,
  provenanceText, readsText, spanText, stepText, trainingVsAnalysis,
} from "./analyses";
import { analysisQuery, differences, overviewQuery, scoreRange, scoring } from "./overview";
import { analysedAnswer, analysisMissionAnswer, FIRST, PROBE_1, PROBE_2, PROBES_FILE, SECOND } from "./overviewTesting";

test("an outcome from analyses is asked by its mission file, quantity, own settings and checkpoint", () => {
  const asked = askingEntry(analysedAnswer().analysis_entries[1]!);
  expect(asked).toEqual({ file: "campaigns/vit/missions/probes.yaml", quantity: "probe/acc", settings: { "probe.depth": 2 },
    part: null, field: null, checkpoint: "latest", higherIsBetter: true });
  expect(overviewQuery("m.yaml", { analysis: { ...asked, checkpoint: "best", field: "max" } })).toEqual({
    file: "m.yaml", analysis: "campaigns/vit/missions/probes.yaml", quantity: "probe/acc:max", own: "{\"probe.depth\":2}",
    checkpoint: "best", field: "max" });
  expect(analysisQuery(undefined)).toEqual({});
  // Another entry of the same quantity keeps how it was read; a loss is lower-better.
  const again = askingEntry(analysedAnswer().analysis_entries[0]!, { ...asked, field: "max", checkpoint: "best", higherIsBetter: false });
  expect([again.field, again.checkpoint, again.higherIsBetter]).toEqual(["max", "best", false]);
  expect(askingEntry({ ...analysedAnswer().analysis_entries[0]!, quantity: "probe/loss", higher_is_better: false }).higherIsBetter).toBe(false);
});

test("an entry is named by its file and own settings in short", () => {
  expect(ownText({ "probe.depth": 2, "head:kind": "linear" })).toBe("depth 2, kind linear");
  expect(ownText({})).toBe("as written");
  expect(entryText({ file: "a/probes.yaml", settings: { "probe.depth": 1 } })).toBe("probes.yaml · depth 1");
  expect(entryText({ file: "a/probes.yaml", settings: {} })).toBe("probes.yaml");
  expect([stepText(800), stepText(20000), stepText(1500)]).toEqual(["800", "20k", "1.5k"]);
  expect([ordinal(1), ordinal(2), ordinal(3), ordinal(4), ordinal(11), ordinal(22)]).toEqual(["1st", "2nd", "3rd", "4th", "11th", "22nd"]);
});

test("the checkpoints a configuration's analyses span are said in short", () => {
  expect(spanText(analysedAnswer().analysed[0]!)).toBe("10k–20k");
});

test("what each analysis launch read is said by the launches' numbers", () => {
  const mission = analysedAnswer().analyses[0]!;
  const numbers = new Map([[FIRST, 1], [SECOND, 2]]);
  expect(readsText(mission, numbers)).toBe("#1 reads #1 · #2 reads #2");
  expect(readsText(mission, numbers, [PROBE_2])).toBe("#2 reads #2");
  expect(readsText(mission, numbers, [PROBE_1])).toBe("#1 reads #1");
});

test("training vs analysis pairs the configurations both scored and analysed; the best by the analysis is ranked by the runs", () => {
  const overview = analysedAnswer();
  const paired = trainingVsAnalysis(overview, 0);
  expect(paired.map((item) => [item.configuration, item.training, item.analysis])).toEqual([[1, 0.73, 0.66], [2, 0.71, 0.6], [3, 0.75, 0.62]]);
  expect(bestByAnalysis(paired)).toMatchObject({ configuration: 1, trainingRank: 2 });
  expect(bestByAnalysis([])).toBeNull();
});

test("an analysis scoring the page sets which way is better", () => {
  const overview = analysedAnswer({ analysis: { entry: 0, file: "p.yaml", quantity: "probe/loss", settings: {}, part: null, field: null,
    checkpoint: "latest", higher_is_better: false } });
  expect(scoring(overview)).toEqual({ tag: "probe/loss", higher_is_better: false });
  expect(scoreRange(overview)).toEqual({ worst: 0.75, best: 0.7 });
  expect(scoring(analysedAnswer())).toEqual({ tag: "val/acc", higher_is_better: true });
});

test("an analysis mission's experiments are named in short, what each launch read said", () => {
  expect(namesText(["eval/probe/012", "eval/probe/013", "eval/probe/014", "eval/probe/015", "eval/probe/020"])).toBe("eval/probe/012–015, 020");
  expect(namesText(["a/b/002", "a/b/003"])).toBe("a/b/002, 003");
  expect(namesText(["x/one", "y/two"])).toBe("x/one · y/two");
  const overview = analysisMissionAnswer();
  expect(launchReads(overview)).toEqual(new Map([[PROBE_1, "sweep.yaml #1"], [PROBE_2, "sweep.yaml #2"]]));
  expect(iterationSpan([20000, 10000, 40000])).toBe("10k–40k");
  expect(iterationSpan([500])).toBe("at 500");
});

test("an analysis configuration's changed settings say the launches they were made in", () => {
  const overview = analysisMissionAnswer();
  const numbers = new Map([[PROBE_1, 1], [PROBE_2, 2]]);
  const [lr, depth] = differences(overview, 3);
  expect(provenanceText(overview, 3, lr!, numbers, PROBES_FILE)).toBe("vary in sweep #2");       // the training read
  expect(provenanceText(overview, 3, depth!, numbers, PROBES_FILE)).toBe("vary in probes #2");   // its own launch
  const written = { ...depth!, value: { ...depth!.value, origin: { kind: "session", file: "configs/probe-deep.yaml", at: null, as_written: null } } };
  expect(provenanceText(overview, 3, written, numbers, PROBES_FILE)).toBe("probe-deep.yaml");
});

test("a configuration's values along the checkpoints are those of what scores the page", () => {
  expect(alongCheckpoints(analysisMissionAnswer(), 3).map((point) => point.iteration)).toEqual([10000, 20000]);
  const analysed = analysedAnswer();
  expect(alongCheckpoints(analysed, 3)).toEqual([]);                  // scored by its own runs
  const scored = analysedAnswer({ analysis: { entry: 1, file: PROBES_FILE, quantity: "probe/acc", settings: { "probe.depth": 2 }, part: null,
    field: null, checkpoint: "latest", higher_is_better: true } });
  expect(alongCheckpoints(scored, 3).map((point) => point.value.mean)).toEqual([0.4, 0.45]);
  expect(alongCheckpoints(scored, 1)).toEqual([]);
});
