import { expect, test } from "vitest";

import { ARROW_NEON, KIND_NEON } from "../../../ui/sessionPalette";
import { apartOn, joinedTo, nearestLines, nodeOf, pairGraph, pairNodes, sameEverywhere, settingsApart } from "./compared";
import { componentsAnswer, filesAnswer } from "./componentsTesting";

const LABELS = ["train", "attn", "quick"];
const COLOURS = ["#111111", "#222222", "#333333"];

test("two sides are apart on a setting when they are in different groups of it, or one alone is without it", () => {
  const setting = { fact: 0, groups: [[0, 2], [1]], lacking: [3, 4] };
  expect(apartOn(setting, 0, 2)).toBe(false);
  expect(apartOn(setting, 0, 1)).toBe(true);
  expect(apartOn(setting, 1, 3)).toBe(true);
  expect(apartOn(setting, 3, 4)).toBe(false);
});

test("the settings two sides are apart on are counted from who agrees on each", () => {
  const { differences } = filesAnswer(3);
  expect(settingsApart(differences, 0, 1)).toEqual([0, 1]);
  expect(settingsApart(differences, 0, 2)).toEqual([2]);
  expect(settingsApart(differences, 1, 2)).toEqual([0, 1, 2]);
});

test("each side is joined to the sides it differs least from, once, with how many settings apart", () => {
  expect(nearestLines(filesAnswer(3).differences, 3)).toEqual([{ a: 0, b: 1, apart: 2 }, { a: 0, b: 2, apart: 1 }]);
  // Two as near: joined to both.
  const even = [{ fact: 0, groups: [[0], [1], [2]], lacking: [] }];
  expect(nearestLines(even, 3).map((line) => [line.a, line.b])).toEqual([[0, 1], [0, 2], [1, 2]]);
});

test("a component both sides have is the same or not; one only a side has is that side's; one neither has is left out", () => {
  const found = pairNodes(componentsAnswer(3), filesAnswer(3).differences, [0, 1]);
  const said = Object.fromEntries(found.map((each) => [each.node.label, [each.where, each.same, each.apart]]));
  expect(said).toEqual({
    "session settings": ["both", true, []], event_emitter: ["both", true, []], data_recorder: ["both", true, []],
    checkpointer: ["both", false, [0]], forward_context: [1, false, []], backward: [1, false, []],
  });
  // Train and quick: only the session's own settings differ; what attn alone has is not theirs.
  const others = pairNodes(componentsAnswer(3), filesAnswer(3).differences, [0, 2]);
  expect(others.map((each) => each.node.label)).toEqual(["session settings", "event_emitter", "checkpointer", "data_recorder"]);
  expect(others.filter((each) => !each.same).map((each) => [each.node.label, each.apart])).toEqual([["session settings", [2]]]);
});

test("the drawing of two sides: kinds in the session graph's colours, a side's own components in its ring, arrows dashed where only one has them", () => {
  const { graph, style, glows } = pairGraph(componentsAnswer(2), filesAnswer(2).differences, [0, 1], LABELS, COLOURS);
  const node = (id: string) => graph.nodes.find((each) => each.id === id)!;

  // A step, a hook and a resource are coloured as the session graph colours them.
  const colourOf = (id: string) => style.colours!.kind![style.colourings.kind!(node(id))];
  expect(colourOf("component:backward")).toBe(KIND_NEON.step);
  expect(colourOf("component:checkpointer")).toBe(KIND_NEON.hook);
  expect(colourOf("component:event_emitter")).toBe(KIND_NEON.resource);
  expect(new Set(["settings", "component:backward", "component:checkpointer", "component:event_emitter"].map(colourOf)).size).toBe(4);

  // One both have floats in the open space; one only attn has is in attn's ring, in attn's colour.
  const ring = style.groupings!.side!;
  expect(ring(node("component:checkpointer"))).toEqual([]);
  expect(ring(node("component:backward"))).toMatchObject([{ name: "attn", colour: COLOURS[1] }]);
  expect(ring(node("component:forward_context"))[0]!.key).toBe(ring(node("component:backward"))[0]!.key);

  // The one whose settings differ glows and says how many; the same ones do not.
  expect(glows.get("component:checkpointer")).toEqual([KIND_NEON.hook]);
  expect(glows.get("component:event_emitter")).toEqual([]);
  expect(style.name(node("component:checkpointer"))).toBe("checkpointer ①");
  expect(style.name(node("component:event_emitter"))).toBe("event_emitter");
  expect(style.says(node("component:checkpointer"))).toEqual(["checkpointer", "hook · Checkpointer", "1 setting differs"]);
  expect(style.says(node("component:backward")).at(-1)).toBe("only attn has it");

  // Arrows in the session graph's colours; one only attn has is dashed.
  const line = (source: string, target: string) => style.relations[graph.edges.find((edge) => edge.source === source && edge.target === target)!.relation]!;
  expect(line("component:checkpointer", "component:event_emitter")).toEqual({ says: "needs", colour: ARROW_NEON.requires });
  expect(line("component:backward", "component:forward_context")).toEqual({ says: "needs, only one has it", colour: ARROW_NEON.requires, pattern: "dashed" });
  expect(line("component:backward", "component:checkpointer")).toMatchObject({ colour: ARROW_NEON.reads, pattern: "dashed" });
  expect(graph.relations).toEqual(expect.arrayContaining(graph.edges.map((edge) => edge.relation)));
});

test("a component neither of the two sides has is not drawn, nor its arrows", () => {
  const { graph } = pairGraph(componentsAnswer(3), filesAnswer(3).differences, [0, 2], LABELS, COLOURS);
  expect(graph.nodes.map((node) => node.label)).not.toContain("backward");
  expect(graph.edges.map((edge) => edge.relation)).toEqual(["requires", "requires"]);
});

test("a component of the sides answer is found in the graph by its name; the session's own entries are one node", () => {
  const compared = componentsAnswer(2);
  expect(nodeOf(compared, "checkpointer", [0, 1])).toBe("component:checkpointer");
  expect(nodeOf(compared, null, [0, 1])).toBe("settings");
  expect(nodeOf(compared, "not_there", [0, 1])).toBeNull();
  // A name holding another class on each side is two nodes: the one the two sides shown have.
  const two = { nodes: [
    { ...compared.nodes[1]!, id: "component:model@Small", label: "model", sides: [0] },
    { ...compared.nodes[1]!, id: "component:model@Large", label: "model", sides: [1, 2] },
  ] };
  expect(nodeOf(two, "model", [1, 2])).toBe("component:model@Large");
});

test("a component's arrows among two sides: each way, with the sides that have it and the keys read", () => {
  const compared = componentsAnswer(2);
  expect(joinedTo(compared, "component:checkpointer", [0, 1]).map((each) => [each.relation, each.out, each.other.label, each.sides, each.asked])).toEqual([
    ["requires", true, "event_emitter", [0, 1], []],
    ["reads", false, "backward", [1], ["loss"]],
  ]);
  expect(sameEverywhere(compared).map((node) => node.label)).toEqual(["session settings", "event_emitter", "data_recorder"]);
});
