import { describe, expect, test } from "vitest";

import { NEON_LOOK } from "../look";
import { DEFAULT_FORCES, type GraphScene, type SceneDot } from "../scene";
import { diskLayout, distance, moved } from "./poincareDisk";

function dot(id: string, tier: number | null, rings: string[] = []): SceneDot {
  return { id, label: id, name: id, size: 10, colour: "#00e5ff", dashed: false, centreDot: null, wrong: false, lit: false, dimmed: false,
    named: false, says: [id], tier, rings };
}

function sceneOf(dots: SceneDot[], lines: [string, string][]): GraphScene {
  return { dots, lines: lines.map(([source, target]) => ({ source, target, says: "", dashed: false, dimmed: false })), rings: [],
    look: NEON_LOOK, forces: DEFAULT_FORCES };
}

/** A campaign: 6 shared components, 10 sessions each including two, 4 missions each running two sessions, each mission
 * with 2 or 3 launches of 1 to 12 experiments. */
function campaign(): GraphScene {
  const dots: SceneDot[] = [];
  const lines: [string, string][] = [];
  for (let at = 0; at < 6; at += 1) dots.push(dot(`component-${at}`, 1));
  for (let at = 0; at < 10; at += 1) {
    dots.push(dot(`session-${at}`, 2));
    lines.push([`session-${at}`, `component-${at % 6}`], [`session-${at}`, `component-${(at * 5 + 1) % 6}`]);
  }
  const sizes = [1, 12, 3, 7, 2, 9, 4, 1, 6, 11];
  let next = 0;
  for (let mission = 0; mission < 4; mission += 1) {
    dots.push(dot(`m${mission}`, 3, [`m${mission}`]));
    lines.push([`m${mission}`, `session-${mission * 2}`], [`m${mission}`, `session-${(mission * 3 + 1) % 10}`]);
    for (let launch = 0; launch < 2 + (mission % 2); launch += 1) {
      const id = `m${mission}/l${launch}`;
      dots.push(dot(id, 4, [`m${mission}`]));
      lines.push([id, `m${mission}`]);
      for (let experiment = 0; experiment < sizes[next % sizes.length]!; experiment += 1) {
        dots.push(dot(`${id}/e${experiment}`, 5, [`m${mission}`]));
        lines.push([`${id}/e${experiment}`, id]);
      }
      next += 1;
    }
  }
  return sceneOf(dots, lines);
}

const radius = (z: { x: number; y: number }) => Math.hypot(z.x, z.y);

describe("the disk layout", () => {
  test("every dot lies inside the disk, each tier on a band further out than the tier above it", () => {
    const scene = campaign();
    const layout = diskLayout(scene);
    const byTier = new Map<number, number[]>();
    for (const each of scene.dots) {
      const at = layout.at.get(each.id)!;
      expect(radius(at)).toBeLessThan(1);
      byTier.set(each.tier!, [...(byTier.get(each.tier!) ?? []), radius(at)]);
    }
    const tiers = [...byTier.keys()].sort();
    for (let at = 1; at < tiers.length; at += 1) {
      expect(Math.min(...byTier.get(tiers[at]!)!)).toBeGreaterThan(Math.max(...byTier.get(tiers[at - 1]!)!));
    }
  });

  test("a scene is laid out the same way each time", () => {
    const [one, two] = [diskLayout(campaign()), diskLayout(campaign())];
    expect([...two.at]).toEqual([...one.at]);
  });

  test("each launch's experiments lie together on their band, however many", () => {
    const scene = campaign();
    const layout = diskLayout(scene);
    const experiments = scene.dots.filter((each) => each.tier === 5)
      .map((each) => ({ family: each.id.replace(/\/e\d+$/, ""), turn: Math.atan2(layout.at.get(each.id)!.y, layout.at.get(each.id)!.x) }))
      .sort((a, b) => a.turn - b.turn);
    // Round the band, each family is one run: as many changes of family as families (one where the circle closes).
    let changes = 0;
    for (let at = 0; at < experiments.length; at += 1) {
      if (experiments[at]!.family !== experiments[(at + 1) % experiments.length]!.family) changes += 1;
    }
    expect(changes).toBe(new Set(experiments.map((each) => each.family)).size);
  });

  test("a dot with several parents is drawn towards its other parents", () => {
    const dots = ["a", "b", "c"].flatMap((root) => [dot(root, 1), ...[1, 2, 3, 4].map((at) => dot(`${root}${at}`, 2))]);
    const lines: [string, string][] = ["a", "b", "c"].flatMap((root) => [1, 2, 3, 4].map((at) => [`${root}${at}`, root] as [string, string]));
    const alone = diskLayout(sceneOf([...dots, dot("x", 2)], [...lines, ["x", "a"]]));
    const shared = diskLayout(sceneOf([...dots, dot("x", 2)], [...lines, ["x", "a"], ["x", "c"]]));
    expect(distance(shared.at.get("x")!, shared.at.get("c")!)).toBeLessThan(distance(alone.at.get("x")!, alone.at.get("c")!));
  });

  test("a dot of no tier lies a band below the dot of a tier it is joined to", () => {
    const layout = diskLayout(sceneOf([dot("mission", 1), dot("file", null)], [["mission", "file"]]));
    expect(radius(layout.at.get("file")!)).toBeGreaterThan(radius(layout.at.get("mission")!));
  });
});

describe("moving the disk", () => {
  test("a point is brought to the middle; moving back undoes it, and distances are kept", () => {
    const [a, p, q] = [{ x: 0.6, y: -0.3 }, { x: -0.2, y: 0.5 }, { x: 0.7, y: 0.6 }];
    expect(radius(moved(a, a))).toBeLessThan(1e-12);
    const back = moved(moved(p, a), { x: -a.x, y: -a.y });
    expect([back.x, back.y].map((each) => Number(each.toFixed(12)))).toEqual([p.x, p.y]);
    expect(distance(moved(p, a), moved(q, a))).toBeCloseTo(distance(p, q), 9);
  });
});
