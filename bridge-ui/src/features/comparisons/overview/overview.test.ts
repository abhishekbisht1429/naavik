import { expect, test } from "vitest";

import {
  BEST_COLOUR, comparedRuns, configurationNames, differences, drawnEnds, linkChanges, linkEnds, linkVerdict, type Overview, overviewKey, overviewOf, overviewQuery, inkOn, scoreColour, SCORE_RAMP, settingNames,
  pairDifferences, runLabels, shortText, standing, startNames, valueText, variedText, verdictText,
} from "./overview";
import { tagGroups } from "./TagChooser";
import { runStateColour, runStateCounts, runStateText } from "./runStates";
import { TONE_COLOURS } from "../../../ui/graphs";
import { FIRST, overviewAnswer, SECOND } from "./overviewTesting";

test("a configuration is named by its session file's letter, its own as written first", () => {
  const overview = overviewAnswer();

  expect(configurationNames(overview)).toEqual(["A0", "A1", "B0", "B1"]);
  expect(startNames(overview)).toEqual(["train.yaml", "attn.yaml"]);
  const edited = overviewAnswer({ starts: [overview.starts[0]!, { ...overview.starts[0]!, version: 2, configuration: 2 }] });
  expect(startNames(edited)).toEqual(["train.yaml v1", "train.yaml v2"]);
});

test("settings are named by the end of their path, longer only where two would read alike", () => {
  expect(settingNames([
    { component: "optimizer", path: ["optimizer", "kwargs", "lr"] },
    { component: "scheduler", path: ["scheduler", "kwargs", "lr"] },
    { component: null, path: ["session_config", "max_iterations"] },
  ])).toEqual(["optimizer.kwargs.lr", "scheduler.kwargs.lr", "max_iterations"]);
});

test("values are written briefly", () => {
  expect(valueText(0.0003)).toBe("3e-4");
  expect(valueText(2000)).toBe("2000");
  expect(valueText(0.05)).toBe("0.05");
  expect(valueText(["head.*"])).toBe('["head.*"]');
  expect(valueText(1, false)).toBe("(none)");
});

test("a link points at the better end and says what changes toward it, and by how much", () => {
  const overview = overviewAnswer();
  const [setting, file] = [overview.links[0]!, overview.links[1]!];

  expect(linkEnds(setting, overview.configurations)).toEqual({ from: 0, to: 1 });
  expect(linkChanges(overview, setting, 0, 1)).toEqual(["lr → 3e-4"]);
  expect(linkChanges(overview, file, 0, 2)).toEqual(['frozen → ["head.*"]']);
  const format = (value: number) => value.toFixed(3);
  expect(verdictText(setting, 1, format)).toBe("+0.030");
  expect(verdictText(setting, 0, format)).toBe("−0.030");
  expect(verdictText({ ...setting, verdict: "about" }, 1, format)).toBe("≈");
  expect(verdictText({ ...setting, verdict: "one_run" }, 1, format)).toBe("+0.030 · 1 run");
  expect(verdictText({ ...setting, verdict: "unknown", difference: null }, 1, format)).toBe("");
  // Worse toward b: the arrow turns round.
  expect(linkEnds({ ...setting, difference: -0.03, better: 0 }, overview.configurations)).toEqual({ from: 1, to: 0 });
});

test("a link on the path to the best is drawn along the path, from the start outwards, whatever its verdict says", () => {
  const base = overviewAnswer();
  // A0 → B0 → B1: worse toward B0 (A0 the better end), then not known at all.
  const links = base.links.map((link, index) => index === 1 ? { ...link, difference: -0.01, better: 0 }
    : index === 3 ? { ...link, verdict: "unknown", difference: null, better: null } : link);
  const overview = { ...base, links, path: [0, 2, 3], path_links: [1, 3] };

  expect(drawnEnds(overview, 1)).toEqual({ from: 0, to: 2 });
  expect(drawnEnds(overview, 3)).toEqual({ from: 2, to: 3 });
  // Off the path: by its verdict, as ever.
  expect(drawnEnds(overview, 0)).toEqual(linkEnds(links[0]!, overview.configurations));
  expect(drawnEnds({ ...overview, links: links.map((link) => ({ ...link, difference: -0.03, better: link.a })) }, 0)).toEqual({ from: 1, to: 0 });
});

test("a configuration's differences are each setting it changed from its session file as written", () => {
  const overview = overviewAnswer();

  const changed = differences(overview, 3);
  expect(changed.map((item) => [item.name, valueText(item.written.value), valueText(item.value.value), item.value.origin?.kind]))
    .toEqual([["lr", "1e-3", "3e-4", "vary"]]);
  expect(differences(overview, 2)).toEqual([]);
});

test("a launch says what it varied, the session files' own setting as the session file", () => {
  const overview = overviewAnswer();

  expect(variedText(overview, overview.launches[0]!)).toBe("varied lr");
  expect(variedText(overview, { ...overview.launches[0]!, varied: [1, 0] })).toBe("varied session file × lr");
  expect(variedText(overview, { ...overview.launches[0]!, varied: [] })).toBe("nothing varied");
});

test("scores colour from the worst to the best end of the ramp", () => {
  expect(scoreColour(0.7, 0.7, 0.75)).toBe(SCORE_RAMP[0]);
  expect(scoreColour(0.75, 0.7, 0.75)).toBe(SCORE_RAMP.at(-1));
});

test("the scores' colours end in the best's gold, each score lighter than a worse one all the way, so they read in grey too", () => {
  expect(scoreColour(0.75, 0.7, 0.75)).toBe(BEST_COLOUR);
  // Lower may be better: the best end is the best's then too.
  expect(scoreColour(0.2, 0.9, 0.2)).toBe(BEST_COLOUR);

  // How light a colour is to the eye (its relative luminance).
  const light = (colour: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255)
      .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const along = Array.from({ length: 101 }, (_, index) => light(scoreColour(index / 100, 0, 1)));
  along.slice(1).forEach((value, index) => expect(value).toBeGreaterThan(along[index]!));
  // And the letters written on each are of the ink that stands out on it more: none is lost on its ground.
  for (let index = 0; index <= 100; index += 1) {
    const ground = scoreColour(index / 100, 0, 1);
    const against = (ink: string) => (Math.max(light(ink), light(ground)) + 0.05) / (Math.min(light(ink), light(ground)) + 0.05);
    expect(against(inkOn(ground))).toBeGreaterThan(3);
  }
});

test("the overview is asked its outcome and launches", () => {
  const query = overviewQuery("m.yaml", { metric: "train/loss", higherIsBetter: false, reading: "best", launches: ["a", "b"] });

  expect(query).toMatchObject({ file: "m.yaml", metric: "train/loss:min", reading: "best", launch: ["a", "b"] });
  expect(overviewQuery("m.yaml", { reading: "last", launches: [] })).not.toHaveProperty("metric");
});

test("long values are said in short: a path by its last parts, other text cut in the middle", () => {
  const path = "/root/project/tmp/missions/checkpoint-copies/b2f75ac91b478e534d6fcbe105/tasks/job_0/sessions/s1/checkpoints/1950";
  expect(shortText(path)).toBe("…/sessions/s1/checkpoints/1950");
  expect(shortText(path, 20)).toBe("…/checkpoints/1950");
  expect(shortText("short")).toBe("short");
  const long = "a".repeat(20) + "b".repeat(20);
  expect(shortText(long, 11)).toBe("aaaaa…bbbbb");
  expect(shortText("/" + "x".repeat(40), 12)).toHaveLength(12);         // a last part too long itself: cut too
});

test("tags are grouped by the first part two or more share; the others whole, first", () => {
  expect(tagGroups(["val/acc", "optimizer/lr", "loss", "optimizer/momentum"])).toEqual([
    { prefix: "", tags: [{ tag: "val/acc", shown: "val/acc" }, { tag: "loss", shown: "loss" }] },
    { prefix: "optimizer/", tags: [{ tag: "optimizer/lr", shown: "lr" }, { tag: "optimizer/momentum", shown: "momentum" }] },
  ]);
});

test("a run's state is told in Home's colours, by Home's names, with its launch's own word where it says more", () => {
  expect(["finished", "running", "queued", "stopped", "failed"].map((state) => runStateColour(state)))
    .toEqual([TONE_COLOURS.green, TONE_COLOURS.blue, TONE_COLOURS.yellow, TONE_COLOURS.orange, TONE_COLOURS.red]);
  expect(runStateColour(null)).toBe(TONE_COLOURS.gray);
  expect(runStateText("stopped", "cancelled")).toBe("stopped (cancelled)");
  expect(runStateText("failed", "timeout")).toBe("failed (timeout)");
  expect(runStateText("finished", "done")).toBe("done");
  expect(runStateText("queued", "queued")).toBe("waiting");
  expect(runStateCounts([{ state: "finished" }, { state: "running" }, { state: "finished" }]))
    .toEqual([{ state: "running", count: 1 }, { state: "finished", count: 2 }]);
});

test("two linked configurations' verdict is their link's, turned round from the other end; others have none here", () => {
  const overview = overviewAnswer();
  // B1 and B0 are linked (B0 → B1 better by .04): from B1 to B0 the difference is turned round.
  expect(linkVerdict(overview, 3, 2)).toMatchObject({ verdict: "better", difference: -0.04, better: 3 });
  expect(linkVerdict(overview, 2, 3)).toMatchObject({ verdict: "better", difference: 0.04, better: 3 });
  expect(linkVerdict(overview, 3, 0)).toBeNull();
});

test("two configurations differ in their session file, first, and in each setting whose values are not the same", () => {
  const differ = pairDifferences(overviewAnswer(), 0, 3);
  expect(differ.map((difference) => difference.name)).toEqual(["session file", "lr", "frozen"]);
  expect(differ[0]).toMatchObject({ from: { value: "train.yaml" }, to: { value: "attn.yaml" } });
  expect(pairDifferences(overviewAnswer(), 0, 1).map((difference) => difference.name)).toEqual(["lr"]);
});

test("a run is named by its configuration and its name, and by its launch's number where another launch has one of that name", () => {
  const runs = [
    { launch: FIRST, name: "job_0/vit/001", configuration: 1 }, { launch: SECOND, name: "job_0/vit/001", configuration: 1 },
    { launch: SECOND, name: "job_0/vit/002", configuration: 0 },
  ];
  const { label, configurationOf } = runLabels(overviewAnswer(), runs, ["A0", "B8"]);
  expect([`${FIRST}/job_0/vit/001`, `${SECOND}/job_0/vit/001`, `${SECOND}/job_0/vit/002`].map(label))
    .toEqual(["B8 #1 job_0/vit/001", "B8 #2 job_0/vit/001", "A0 job_0/vit/002"]);
  expect(configurationOf(`${SECOND}/job_0/vit/002`)).toBe(0);
  // Known by its name alone: its run where only one has it; else the line keeps its own name.
  expect(label("job_0/vit/002")).toBe("A0 job_0/vit/002");
  expect(label("job_0/vit/001")).toBe("job_0/vit/001");
});

test("two configurations differ in a setting whose values differ, however little", () => {
  const base = overviewAnswer();
  const facts = base.facts.map((fact, index) => (index === 0
    ? { ...fact, values: fact.values.map((each, at) => ({ ...each, value: at === 0 ? 0.12341 : at === 1 ? 0.12344 : each.value })) }
    : fact));
  const overview = overviewAnswer({ facts });

  expect(pairDifferences(overview, 0, 1).map((difference) => difference.name)).toContain(settingNames(overview.facts)[0]);
});

test("the Comparisons page is asked for the runs as the overview scores them: by their tag and its last N", () => {
  const overview = overviewAnswer();
  const asked = comparedRuns(overview, [0, 1]);
  expect(asked.metric).toEqual(["val/acc:max"]);
  expect(asked.last_n).toBe(5);
  expect(asked.experiment).toHaveLength(4);
  // Scored by an analysis: none of the runs' tags is it, so no tag is put first.
  const analysed = comparedRuns({ ...overview, analysis: { quantity: "probe/acc", higher_is_better: true } as Overview["analysis"] }, [0, 1]);
  expect(analysed.metric).toEqual([]);
});

test("a configuration's standing is the core's rank, measured by the best (the best by the second)", () => {
  const overview = overviewAnswer();
  expect(standing(overview, 3)).toEqual({ rank: 0, other: { at: 1, mean: 0.73 } });
  expect(standing(overview, 0)).toEqual({ rank: 3, other: { at: 3, mean: 0.75 } });
  const unscored = overviewAnswer({ configurations: overview.configurations.map((each, at) => (at === 0 ? { ...each, score: null, rank: null } : each)) });
  expect(standing(unscored, 0)).toEqual({ rank: null, other: null });
});

test("a component not every configuration has is named as its entry, beside its settings", () => {
  expect(settingNames([
    { component: "other_model", path: [] }, { component: "other_model", path: ["depth"] }, { component: "optimizer", path: ["optimizer", "kwargs", "lr"] },
  ])).toEqual(["other_model entry", "depth", "lr"]);
});

test("an overview is asked of a mission file, or of what targets name; a reader's choices are kept by either", () => {
  expect(overviewQuery("m.yaml", {})).toEqual({ file: "m.yaml" });
  const targets = ["tag:keep", "launch:sweep-1"];
  expect(overviewQuery({ targets }, { reading: "last" })).toEqual({ target: targets, reading: "last" });
  expect(overviewOf({ file: "m.yaml", targets: [] })).toBe("m.yaml");
  expect(overviewOf({ file: null, targets })).toEqual({ targets });
  expect(overviewKey({ file: null, targets })).toBe("tag:keep launch:sweep-1");
  expect(overviewKey({ file: "m.yaml", targets: [] })).toBe("m.yaml");
});
