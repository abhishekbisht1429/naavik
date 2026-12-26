import { expect, test } from "vitest";

import { FILE_LEVEL } from "./configurationTree";
import { experimentLines, keptLines, orderedValues, scaleTicks, settingEffects, STEP_AXIS } from "./effects";
import { analysedAnswer, analysisMissionAnswer, FIRST, overviewAnswer } from "./overviewTesting";

test("values are ordered: numbers by size, then the rest naturally, each once", () => {
  expect(orderedValues([0.001, "b10", 0.0003, "b2", 0.001])).toEqual([0.0003, 0.001, "b2", "b10"]);
});

test("each setting some configurations differ in alone pairs them, and says which value wins and by how much", () => {
  const panels = settingEffects(overviewAnswer());

  expect(panels.map((panel) => panel.level)).toEqual([FILE_LEVEL, "fact:0"]);
  const [file, lr] = panels as [typeof panels[0], typeof panels[0]];
  expect(file.values).toEqual(["attn.yaml", "train.yaml"]);
  expect(file.winner).toEqual({ value: "attn.yaml", wins: 2, of: 2 });
  expect(file.gain).toBeCloseTo(0.015, 6);
  expect(lr.values).toEqual([0.0003, 0.001]);
  expect(lr.pairs.map((pair) => [pair.a, pair.b])).toEqual([[0, 1], [2, 3]]);
  expect(lr.winner).toEqual({ value: 0.0003, wins: 2, of: 2 });
  expect(lr.gain).toBeCloseTo(0.035, 6);
  expect(lr.dots.map((dot) => [dot.configuration, dot.at]).sort()).toEqual([[0, 1], [1, 0], [2, 1], [3, 0]]);
});

test("a panel says what the answer's effect says: the pairs its winner is ahead in, those past the noise apart", () => {
  const base = overviewAnswer();
  // Of lr's two pairs, one within the noise: still ahead in both, by the means.
  const effects = base.effects.map((effect) => (effect.fact === 0
    ? { ...effect, values: effect.values.map((value, at) => (at === effect.winner ? { ...value, clear: 1 } : value)) } : effect));

  const lr = settingEffects(overviewAnswer({ effects })).find((panel) => panel.level === "fact:0")!;
  expect(lr.winner).toEqual({ value: 0.0003, wins: 2, of: 2 });
  expect(lr.clear).toBe(1);
  expect(lr.gain).toBeCloseTo(0.035, 6);

  // No value ahead in any pair: no winner, no gain.
  const none = base.effects.map((effect) => ({ ...effect, winner: null }));
  expect(settingEffects(overviewAnswer({ effects: none })).map((panel) => [panel.winner, panel.gain])).toEqual([[null, null], [null, null]]);
});

test("every experiment is a line through launch, session file, settings and outcome, each growing upwards", () => {
  const overview = overviewAnswer();

  const { axes, lines } = experimentLines(overview, "sweep.yaml");
  expect(axes.map((axis) => axis.key)).toEqual(["launch", FILE_LEVEL, "fact:0", "outcome"]);
  expect(lines).toHaveLength(overview.experiments.length);
  const best = lines.find((line) => overview.experiments[line.experiment]!.value === 0.751)!;
  const worst = lines.find((line) => overview.experiments[line.experiment]!.value === 0.699)!;
  expect(best.at[3]).toBeCloseTo(1, 6);
  expect(worst.at[3]).toBeCloseTo(0, 6);
  // The first launch at the bottom of its axis, the last at the top.
  expect(worst.at[0]).toBe(0);
  expect(best.at[0]).toBe(1);

  // Lower better: the least still at the bottom, the axis saying better is down.
  const lower = experimentLines(overviewAnswer({ outcome: { ...overview.outcome!, higher_is_better: false } }), "sweep.yaml");
  expect(lower.lines.find((line) => line.experiment === worst.experiment)!.at[3]).toBeCloseTo(0, 6);
  expect(lower.axes[3]!.better).toBe("down");
  expect(axes[3]!.better).toBe("up");
});

test("a part of an axis kept keeps the lines inside it; on two axes, those inside both", () => {
  const overview = overviewAnswer();
  const { axes, lines } = experimentLines(overview, "sweep.yaml");

  const top = keptLines(lines, axes, new Map([["outcome", [0.9, 1] as [number, number]]]));
  expect([...top].map((index) => overview.experiments[index]!.configuration)).toEqual([3, 3]);
  const both = keptLines(lines, axes, new Map([["outcome", [0, 1] as [number, number]], ["launch", [0, 0] as [number, number]]]));
  expect(new Set([...both].map((index) => overview.experiments[index]!.launch)).size).toBe(1);
});

/** The overview with each value read at a step: 1000 in the first launch, 2000 in the second; one run unread. */
function readAtSteps(change: Parameters<typeof overviewAnswer>[0] = {}) {
  const base = overviewAnswer(change);
  return { ...base, experiments: base.experiments.map((experiment, index) => (index === 1
    ? { ...experiment, value: null, value_step: null }
    : { ...experiment, value_step: experiment.launch === FIRST ? 1000 : 2000 })) };
}

test("the step each outcome was read at is an axis of its own, just before the outcome, growing upwards", () => {
  const overview = readAtSteps();

  const { axes, lines } = experimentLines(overview, "sweep.yaml");
  expect(axes.map((axis) => axis.key)).toEqual(["launch", FILE_LEVEL, "fact:0", STEP_AXIS, "outcome"]);
  const step = axes[3]!;
  expect(step.name).toBe("step read");
  expect(step.about).toMatch(/val\/acc/);
  expect(step.range).toEqual([1000, 2000]);
  const at = (experiment: number) => lines.find((line) => line.experiment === experiment)!.at[3];
  expect(at(0)).toBe(0);
  expect(at(overview.experiments.length - 1)).toBe(1);
  // No value read: no point on it either.
  expect(at(1)).toBeNull();
  // Kept by a part of it, as any axis.
  const kept = keptLines(lines, axes, new Map([[STEP_AXIS, [0.9, 1] as [number, number]]]));
  expect([...kept].every((index) => overview.experiments[index]!.launch !== FIRST)).toBe(true);
  expect(kept.size).toBe(4);
});

test("the step axis says which point was read; scored by an analysis, it is the checkpoint's iteration", () => {
  const name = (overview: ReturnType<typeof overviewAnswer>) => experimentLines(overview, "sweep.yaml").axes
    .find((axis) => axis.key === STEP_AXIS);
  expect(name(readAtSteps({ outcome: { tag: "val/acc", reading: "best", higher_is_better: true, last_n: 5 } }))!.about).toMatch(/best/);
  const analysis = { entry: 0, file: "p.yaml", quantity: "probe/acc", settings: {}, part: null, field: null, checkpoint: "best", higher_is_better: true };
  const analysed = analysedAnswer({ analysis });
  const scored = name({ ...analysed, experiments: analysed.experiments.map((experiment) => ({ ...experiment, value_step: 20000 })) })!;
  expect(scored.name).toBe("checkpoint iteration");
  expect(scored.about).toMatch(/probe\/acc.*best/);
  expect(scored.range).toEqual([20000, 20000]);
  const mission = name(analysisMissionAnswer())!;
  expect(mission.name).toBe("checkpoint iteration");
  expect(mission.range).toEqual([10000, 20000]);
  // Not said by the answer: no such axis.
  expect(name(overviewAnswer())).toBeUndefined();
});

test("a scale's ticks are its least and most and round values between; a scale of one value, one tick", () => {
  expect(scaleTicks([1950, 10000]).map((tick) => tick.value)).toEqual([1950, 5000, 10000]);
  expect(scaleTicks([0, 30000]).map((tick) => [tick.value, tick.at])).toEqual([[0, 0], [10000, 1 / 3], [20000, 2 / 3], [30000, 1]]);
  expect(scaleTicks([500, 500])).toEqual([{ at: 0.5, value: 500 }]);
});
