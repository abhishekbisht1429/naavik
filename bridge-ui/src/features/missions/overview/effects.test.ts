import { expect, test } from "vitest";

import { FILE_LEVEL } from "./configurationTree";
import { experimentLines, keptLines, orderedValues, settingEffects } from "./effects";
import { overviewAnswer } from "./overviewTesting";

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

test("a pair about equal is no win: the winner is no longer better in all, and no gain is claimed", () => {
  const base = overviewAnswer();
  const overview = overviewAnswer({ links: base.links.map((link, index) => (index === 0 ? { ...link, verdict: "about" } : link)) });

  const lr = settingEffects(overview).find((panel) => panel.level === "fact:0")!;
  expect(lr.winner).toEqual({ value: 0.0003, wins: 1, of: 2 });
  expect(lr.gain).toBeNull();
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
