import { describe, expect, it } from "vitest";

import { keyTip, linkTip, needsTip, outputTip, reachOf } from "./pinTips";
import type { Pin } from "./wiring";

const pin = (extra: Partial<Pin> = {}): Pin =>
  ({ name: "optimizer", category: "resource", local: false, description: null, state: "wired", filler: "adam", ...extra });

describe("what a pin says", () => {
  it("a dependency input: its name, category, what it is for and what fills it", () => {
    expect(needsTip(pin({ description: "Steps the weights." }))).toEqual({
      title: "Needs optimizer", lines: ["a resource", "Steps the weights.", "wired here to adam"] });
    expect(needsTip(pin({ state: "unfilled", filler: null, local: true })).lines)
      .toEqual(["a resource, local to this component", "nothing fills it: required"]);
  });

  it("a role, told apart from a component's name", () => {
    expect(needsTip(pin({ name: "model", asksRole: true })).lines[0]).toBe("a resource role");
  });

  it("an output: what its component provides", () => {
    expect(outputTip("adam", "resource")).toEqual({ title: "adam", lines: ["provides a resource", "drag onto a pin it fits"] });
    expect(linkTip("adam", { consumer: "train", pin: "optimizer" })).toEqual({ title: "adam", lines: ["fills optimizer of train"] });
  });

  it("a key pin: the keys, headed Reads or Writes, and the other end when known", () => {
    expect(keyTip({ writes: true, keys: ["loss", "logits"], with: "backward" }))
      .toEqual({ title: "Writes loss, logits", lines: ["read by backward"] });
    expect(keyTip({ writes: false, keys: ["loss"], missing: true })).toEqual({ title: "Reads loss", lines: ["nothing writes it"] });
    expect(keyTip({ writes: true, keys: ["grad"] }).lines).toEqual(["nothing reads it"]);
  });
});

describe("how far past its mark a pin is pointed at", () => {
  it("as far as it may when its neighbours are far", () => {
    expect(reachOf([{ x: 0, y: 0 }, { x: 60, y: 0 }], 0, 10)).toBe(6);
    expect(reachOf([{ x: 0, y: 0 }], 0, 10)).toBe(6);
  });

  it("never as far as halfway to a close neighbour, so pointing at one never shows the other", () => {
    const dense = [{ x: 0, y: 0 }, { x: 14, y: 0 }, { x: 28, y: 0 }];
    const reach = reachOf(dense, 1, 10);
    expect(reach).toBeLessThan((14 - 10) / 2);
    expect(reachOf([{ x: 0, y: 0 }, { x: 10, y: 0 }], 0, 10)).toBe(0);
  });
});
