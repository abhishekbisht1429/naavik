import { expect, test } from "vitest";

import { analysisMissionNames, entryName, entryShort, entryTitle, namesApart, versionText } from "./analysisNames";
import { launchesText, type Overview } from "./overview";
import { analysedAnswer, FIRST, PROBE_1, PROBE_2, SECOND } from "./overviewTesting";

const GENERATED = "campaigns/vit/missions/launch-analysis/dct_seg-sweep-20261221T060128Z.yaml";

/** The analysed overview, its analysis mission `file` run in two versions (the second: other code, grown config). */
function versioned(file = GENERATED): Overview {
  const answer = analysedAnswer();
  const entry = (depth: number, version: number, configurations: number) => ({
    ...answer.analysis_entries[0]!, file, configurations, version, named: { "probe.depth": depth },
    settings: version === 0 ? { code: "4452c8f54440 (snapshot)", "probe.depth": depth, "hook.every": "absent" }
      : { code: "fdf7ced7b266 (snapshot)", "probe.depth": depth, "hook.every": 5 },
  });
  return {
    ...answer,
    analyses: [{ ...answer.analyses[0]!, file, versions: [
      { settings: { code: "4452c8f54440 (snapshot)", "hook.every": "absent" }, differs: [] },
      { settings: { code: "fdf7ced7b266 (snapshot)", "hook.every": 5 }, differs: ["code", "hook.every"] }] }],
    analysis_entries: [entry(6, 0, 3), entry(12, 0, 2), entry(12, 1, 1)],
  };
}

test("an analysis entry is named by what tells it apart in its mission, and its version when there are several", () => {
  const overview = versioned();
  expect(overview.analysis_entries.map((entry) => entryName(overview, entry))).toEqual(["depth 6 · v1", "depth 12 · v1", "depth 12 · v2"]);
  const one = analysedAnswer();
  expect(one.analysis_entries.map((entry) => entryName(one, entry))).toEqual(["depth 1", "depth 2"]);
  const alone = { ...one, analysis_entries: [{ ...one.analysis_entries[0]!, named: {} }] };
  expect(entryName(alone, alone.analysis_entries[0]!)).toBe("as written");
});

test("a generated analysis file is called by its draft's name, a written one by its file", () => {
  const overview = versioned();
  expect(analysisMissionNames(overview).get(GENERATED)).toBe("dct_seg");
  expect(entryShort(overview, overview.analysis_entries[2]!)).toBe("dct_seg · depth 12 · v2");
  const written = analysedAnswer();
  expect(entryShort(written, written.analysis_entries[0]!)).toBe("probes.yaml · depth 1");
});

test("two generated analysis files of one draft are told apart by their day", () => {
  const answer = analysedAnswer();
  const later = GENERATED.replace("20261221", "20261222");
  const overview: Overview = { ...answer, analyses: [
    { ...answer.analyses[0]!, file: GENERATED, launches: [PROBE_1], reads: { [PROBE_1]: [FIRST] } },
    { ...answer.analyses[0]!, file: later, launches: [PROBE_2], reads: { [PROBE_2]: [SECOND] } }] };
  expect([...analysisMissionNames(overview).values()]).toEqual(["dct_seg (Dec 21)", "dct_seg (Dec 22)"]);
});

test("two generated on one day are told apart by their time too; names are told apart by what they do not share", () => {
  const answer = analysedAnswer();
  const later = GENERATED.replace("T060128Z", "T181500Z");
  const overview: Overview = { ...answer, analyses: [
    { ...answer.analyses[0]!, file: GENERATED, launches: [PROBE_1], reads: { [PROBE_1]: [FIRST] } },
    { ...answer.analyses[0]!, file: later, launches: [PROBE_2], reads: { [PROBE_2]: [SECOND] } }] };
  const names = [...analysisMissionNames(overview).values()];
  expect(names).toEqual(["dct_seg (Dec 21 06:01)", "dct_seg (Dec 21 18:15)"]);
  expect(namesApart(names)).toEqual(["(Dec 21 06:01)", "(Dec 21 18:15)"]);
  expect(namesApart(["dct_seg", "knn probe"])).toEqual(["dct_seg", "knn probe"]);
});

test("a version says its code and what differs from the one before; the whole entry is in its title", () => {
  const overview = versioned();
  const mission = overview.analyses[0]!;
  expect(versionText(mission, 0)).toBe("v1 · code 4452c8f54440 (snapshot)");
  expect(versionText(mission, 1)).toBe("v2 · code fdf7ced7b266 (snapshot) · 1 setting unlike v1: every");
  const title = entryTitle(overview, overview.analysis_entries[2]!);
  expect(title).toContain(GENERATED);
  expect(title).toContain("hook.every: 5");
  expect(entryTitle(overview, overview.analysis_entries[0]!)).not.toContain("absent");
});

test("launch numbers fold a run of three or more", () => {
  expect(launchesText([1, 2, 3, 5])).toBe("#1–3 #5");
  expect(launchesText([4, 5])).toBe("#4 #5");
  expect(launchesText([2, undefined])).toBe("#2 #?");
});
