/** The session canvas: laid out from the session's execution graph and
 * its files (pure), and the page against a fake bridge -- a component
 * opened, a shared value changed for every session sharing it, the
 * edit reviewed in the Changes window and saved. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { drawnBefore, keysSummary } from "./SessionCanvas";
import { nodeOf } from "../configs/session";
import { boxWidth, type CanvasEdge, canvasLayout, type ExecutionGraph, FOOT, headOf, RIBBON_TITLE, RUN_ORDER, sessionsSharing, SETTINGS, tierTitle, componentProblems } from "./canvas";
import { keyTip } from "./pinTips";
import { crossings, overlaps, type Point, LINE_GAP, routeAfter, sharedLength } from "./routes";
import { scopeOf } from "./SessionPage";
import { sessionConfigSchema } from "../configs/catalog";
import { AUTO_SAVE_KEY } from "../../ui/autoSave";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const FILE = "configs/base.yaml";
const SHARED = "configs/model.yaml";
const scalar = (text: string, tag: string, file = FILE) => ({ kind: "scalar", text, tag, origin: { kind: "base", file, override: null } });
const mapping = (entries: [string, unknown][]) => ({ kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })) });

const SESSION = mapping([
  ["session_config", mapping([["components_package", scalar("project.components", "str")]])],
  ["optimizer", mapping([["lr", scalar("3e-4", "float", SHARED)]])],
  ["train", mapping([["clip", scalar("1.0", "float")]])],
  ["evaluate", mapping([])],
]) as never;

const COMPONENTS = [
  { instance: "optimizer", component: "adam", path: ["optimizer"] },
  { instance: "train", component: "train_step", path: ["train"] },
  { instance: "evaluate", component: "eval_step", path: ["evaluate"] },
];

function node(name: string, category: string, component = name, extra: Record<string, unknown> = {}) {
  return {
    name, id: name, component, category, requires: [], wraps: [], activates: [], reads: [], writes: [],
    cadence: null, keys_unknown: null, cadence_unknown: false, ...extra,
  };
}

const GRAPH = {
  session_type: "training", max_iterations: 10, epochs: null, planned: true, problems: [] as string[],
  nodes: [
    node("optimizer", "resource", "adam"),
    node("model", "resource", "vit", { tier: null }),
    node("checkpointer", "hook", "checkpointer", { tier: "outermost" }),
    node("logger", "hook", "console_logger", { tier: "default" }),
    node("ema", "hook", "ema", { tier: "default" }),
    node("timer", "hook", "timer", { tier: "default" }),
    node("train", "step", "train_step"),
    node("evaluate", "step", "eval_step"),
  ],
  edges: [
    { source: "train", target: "optimizer", kind: "requires", asked: "optimizer" },
    { source: "optimizer", target: "model", kind: "requires", asked: "model" },
    { source: "evaluate", target: "train", kind: "reads", asked: "loss" },
    { source: "ema", target: "logger", kind: "wraps", asked: "logger" },
    { source: "logger", target: "train", kind: "reads", asked: "loss" },
    { source: "logger", target: "train", kind: "reads", asked: "lr" },
  ],
  role_bindings: [], consumer_bindings: [], imported: [], dataflow: [],
  setup: [
    { node: "timer", method: "pre_session" },
    { node: "checkpointer", method: "pre_session" },
    { node: "model", method: "setup" },
  ],
  // The engine's one order of the iteration hooks, outermost first; after the steps, its reverse.
  pre_iteration: [
    { node: "checkpointer", method: "pre_iteration_callback" },
    { node: "logger", method: "pre_iteration_callback" },
    { node: "ema", method: "pre_iteration_callback" },
  ],
  steps: [
    { node: "train", method: "step" },
    { node: "train", method: "after" },
    { node: "evaluate", method: "step" },
  ],
  post_iteration: [
    { node: "ema", method: "post_iteration_callback" },
    { node: "logger", method: "post_iteration_callback" },
    { node: "checkpointer", method: "post_iteration_callback" },
  ],
  teardown: [], text: "",
} as unknown as ExecutionGraph;

const FILES = {
  files: [
    { path: FILE, kind: "session", problem: null, session_type: "training" },
    { path: "configs/large.yaml", kind: "session", problem: null, session_type: "training" },
    { path: SHARED, kind: "fragment", problem: null, session_type: null },
    { path: "missions/sweep.yaml", kind: "mission", problem: null, session_type: null },
  ],
  references: [
    { source: FILE, target: SHARED, relation: "includes", at: null },
    { source: "configs/large.yaml", target: SHARED, relation: "includes", at: null },
    { source: "missions/sweep.yaml", target: FILE, relation: "runs", at: null },
  ],
  problems: [],
} as never;

describe("the canvas laid out", () => {
  const input = { graph: GRAPH, base: SESSION, sessionFile: FILE, components: COMPONENTS, files: FILES, changed: ["optimizer.lr", "train"] };
  const layout = canvasLayout(input);
  const byId = new Map(layout.nodes.map((item) => [item.id, item]));
  const parentsOf = (id: string): string[] => {
    const parent = byId.get(id)?.parent;
    return parent ? [parent, ...parentsOf(parent)] : [];
  };
  const inside = (inner: string, outer: string) => {
    const [a, b] = [byId.get(inner)!, byId.get(outer)!];
    return a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
  };

  it("puts the steps down a lane in the order they run, once each", () => {
    const steps = layout.nodes.filter((item) => item.kind === "step");
    expect(steps.map((item) => item.id)).toEqual(["train", "evaluate"]);
    expect(steps[0]!.x).toBe(steps[1]!.x);
    expect(steps[0]!.y + steps[0]!.height).toBeLessThan(steps[1]!.y);
    // No line says the run order: a ribbon down behind the cards, a numbered place per step, which cuts them.
    const ribbon = byId.get(RUN_ORDER)!;
    expect(ribbon).toMatchObject({ kind: "run-order", parent: byId.get("train")!.parent });
    expect(ribbon.markers!.map((marker) => [marker.step, marker.number])).toEqual([["train", 1], ["evaluate", 2]]);
    expect(steps.map((item) => item.marker!.number)).toEqual([1, 2]);
    for (const [at, step] of steps.entries()) {
      expect(ribbon.x).toBeGreaterThan(step.x);
      expect(ribbon.x + ribbon.width).toBeLessThan(step.x + step.width / 2);
      expect(ribbon.y + ribbon.markers![at]!.y).toBeCloseTo(step.y + step.height / 2);
    }
    // Its title above the first card, with room of its own; on past the last.
    expect(steps[0]!.y - ribbon.y).toBeGreaterThanOrEqual(RIBBON_TITLE);
    expect(ribbon.y + ribbon.height).toBeGreaterThan(steps[1]!.y + steps[1]!.height);
  });

  it("wraps the steps in a frame per iteration hook, the first called outermost, each tier in its band", () => {
    expect(parentsOf("train")).toEqual(["ema", "logger", "tier-default", "checkpointer", "tier-outermost"]);
    expect(layout.nodes.filter((item) => item.kind === "tier").map((item) => item.label)).toEqual(["Outermost tier", "Default tier"]);
    for (const [inner, outer] of [["train", "ema"], ["evaluate", "ema"], ["ema", "logger"], ["logger", "tier-default"],
      ["tier-default", "checkpointer"], ["checkpointer", "tier-outermost"]] as const) {
      expect(inside(inner, outer), `${inner} inside ${outer}`).toBe(true);
    }
    // Not written in the session: the session's all the same.
    expect(byId.get("logger")).toMatchObject({ kind: "hook", group: "own", tier: "default" });
    expect(byId.get("logger")!.entry).toBeUndefined();
  });

  it("puts each frame in the middle of the one around it, and the steps in the middle of the innermost", () => {
    const middle = (id: string) => byId.get(id)!.x + byId.get(id)!.width / 2;
    // The steps and the keys' tracks right of them (with their margin): together in the middle.
    // (a key line to a hook outside the innermost one is beside the frames, not the steps)
    const tracks = layout.edges.filter((edge) => edge.kind === "reads" && edge.target !== "logger").flatMap((edge) => edge.route!.map((point) => point.x));
    for (const step of ["train", "evaluate"]) {
      const right = Math.max(byId.get(step)!.x + byId.get(step)!.width, ...tracks.map((track) => track + 14));
      expect((byId.get(step)!.x + right) / 2, `${step} in the middle of ema`).toBeCloseTo(middle("ema"), 5);
    }
    for (const [inner, outer] of [
      ["ema", "logger"],
      ["logger", "tier-default"],
      ["tier-default", "checkpointer"],
      ["checkpointer", "tier-outermost"],
    ] as const) {
      expect(middle(inner), `${inner} in the middle of ${outer}`).toBeCloseTo(
        middle(outer),
        5,
      );
    }
  });

  it("draws no bands when the tiers are not known", () => {
    const untiered = { ...GRAPH, nodes: GRAPH.nodes.map((item) => ({ ...item, tier: null })) } as ExecutionGraph;
    const plain = canvasLayout({ ...input, graph: untiered });
    expect(plain.nodes.some((item) => item.kind === "tier")).toBe(false);
    expect(plain.nodes.find((item) => item.id === "train")!.parent).toBe("ema");
  });

  it("puts a hook that runs only around the session above the iteration, and draws no node for the settings", () => {
    expect(byId.get("timer")).toMatchObject({ kind: "session-hook" });
    expect(byId.get("timer")!.parent).toBeUndefined();
    expect(byId.get("timer")!.y + byId.get("timer")!.height).toBeLessThan(byId.get("tier-outermost")!.y);
    expect(byId.has(SETTINGS)).toBe(false);
    expect(layout.settings).toMatchObject({ kind: "settings", entry: ["session_config"] });
  });

  it("draws a role nothing fills in this session's panel, above what needs it, with a line from it", () => {
    const roles = canvasLayout({ ...input, unfilledRoles: [{ name: "dataset", category: "resource", neededBy: ["model"] }] });
    const at = new Map(roles.nodes.map((item) => [item.id, item]));
    expect(roles.nodes.filter((item) => item.kind === "panel" && !item.parent).map((item) => item.label)).toEqual(["This session", "Shared"]);
    expect(at.get("role:dataset")).toMatchObject({ kind: "role", role: "dataset", component: "resource", parent: "panel-own" });
    expect(at.get("role:dataset")!.y + at.get("role:dataset")!.height).toBeLessThan(at.get("model")!.y);
    // Needed as a component filling it would be: a line from what needs it, drawn as any other.
    expect(roles.edges.find((edge) => edge.target === "role:dataset")).toMatchObject({ source: "model", kind: "requires", onRequest: false });
  });

  it("groups shared components by their full source paths and keeps links between those files", () => {
    const otherFile = `another/${SHARED.split("/").at(-1)}`;
    const multiple = canvasLayout({ ...input,
      components: [...COMPONENTS, { instance: "model", component: "vit", path: ["model"] }],
      base: { kind: "mapping", entries: [
        ...(SESSION as { entries: unknown[] }).entries,
        { key: "model", node: mapping([["depth", scalar("12", "int", otherFile)]]) },
      ] } as never,
    });
    const grouped = new Map(multiple.nodes.map((item) => [item.id, item]));
    const optimizerPanel = grouped.get(grouped.get("optimizer")!.parent!);
    const modelPanel = grouped.get(grouped.get("model")!.parent!);
    expect(optimizerPanel).toMatchObject({ label: SHARED, parent: "panel-shared" });
    expect(modelPanel).toMatchObject({ label: otherFile, parent: "panel-shared" });
    expect(multiple.edges.find(({ source, target }) => source === "optimizer" && target === "model"))
      .toMatchObject({ kind: "requires", route: expect.any(Array) });
  });

  it("puts the other components in a panel per group above the iteration, what is needed above what needs it", () => {
    // What the session gets without writing it is in its own panel: there is no panel of defaults.
    expect(layout.nodes.filter((item) => item.kind === "panel" && !item.parent).map((item) => item.label)).toEqual(["This session", "Shared"]);
    const filePanel = layout.nodes.find((item) => item.kind === "panel" && item.origin === SHARED)!;
    expect(filePanel.parent).toBe("panel-shared");
    expect(byId.get("optimizer")).toMatchObject({ kind: "resource", parent: filePanel.id, group: "shared", origin: SHARED, sharedWith: 1, changed: 1 });
    expect(byId.get("model")).toMatchObject({ parent: "panel-own", group: "own" });
    expect(inside("optimizer", filePanel.id) && inside(filePanel.id, "panel-shared") && inside("model", "panel-own")).toBe(true);
    for (const panel of ["panel-own", "panel-shared"]) {
      expect(byId.get(panel)!.y + byId.get(panel)!.height).toBeLessThan(byId.get("tier-outermost")!.y);
    }
    expect(byId.get("panel-own")!.x + byId.get("panel-own")!.width).toBeLessThan(byId.get("panel-shared")!.x);
    const own = canvasLayout({ ...input, components: [...COMPONENTS, { instance: "model", component: "vit", path: ["model"] }],
      base: { kind: "mapping", entries: [...(SESSION as { entries: unknown[] }).entries, { key: "model", node: mapping([["depth", scalar("12", "int", SHARED)]]) }] } as never });
    const placed = new Map(own.nodes.map((item) => [item.id, item]));
    expect(placed.get("optimizer")!.parent).toBe(placed.get("model")!.parent);
    // This session's own panel first; the iteration in the middle of the panels above it.
    const wide = { ...GRAPH, nodes: [...GRAPH.nodes.map((item) => (item.name === "model" ? { ...item, component: "vision_transformer_with_registers" } : item)),
      ...["tokenizer", "vocabulary", "schedule", "evaluator"].map((name) => node(name, "resource"))] } as ExecutionGraph;
    const mine = canvasLayout({ ...input, graph: wide, components: [...COMPONENTS, { instance: "model", component: "vit", path: ["model"] }],
      base: { kind: "mapping", entries: [...(SESSION as { entries: unknown[] }).entries, { key: "model", node: mapping([["depth", scalar("12", "int")]]) }] } as never });
    const mineAt = new Map(mine.nodes.map((item) => [item.id, item]));
    expect(mineAt.get("model")!.parent).toBe("panel-own");
    expect(mineAt.get("panel-own")!.x).toBeLessThan(mineAt.get("panel-shared")!.x);
    const panels = mine.nodes.filter((item) => item.kind === "panel");
    const [left, right] = [Math.min(...panels.map((item) => item.x)), Math.max(...panels.map((item) => item.x + item.width))];
    const outermost = mineAt.get("tier-outermost")!;
    expect(right - left).toBeGreaterThan(outermost.width);
    expect(outermost.x + outermost.width / 2).toBeCloseTo((left + right) / 2);
    expect(placed.get("model")!.y + placed.get("model")!.height).toBeLessThan(placed.get("optimizer")!.y);
    expect(own.edges.find((edge) => edge.id.startsWith("requires-optimizer"))).toMatchObject({ target: "model", from: "top", to: "bottom" });
    expect(byId.get("train")).toMatchObject({ group: "own", changed: 1 });
  });

  it("draws what a step needs, always, at its pin", () => {
    const needs = layout.edges.find((edge) => edge.id.startsWith("requires-train"))!;
    expect(needs).toMatchObject({ target: "optimizer", asked: "optimizer", onRequest: false });
    // Its pin is where its line starts: on the step's left or right, in its top half.
    const train = byId.get("train")!;
    const pin = train.pinPoints!.find((item) => item.name === "optimizer")!;
    expect(["left", "right"]).toContain(pin.side);
    expect(needs.route![0]).toMatchObject({ x: train.x + pin.x, y: train.y + pin.y });
    expect(pin.y).toBeLessThan(train.height / 2);
    expect(layout.edges.find((edge) => edge.id.startsWith("requires-optimizer"))).toMatchObject({ target: "model", onRequest: false });
    const frames = ["tier-outermost", "checkpointer"].map((id) => byId.get(id)!);
    expect(frames[1]!.x - frames[0]!.x).toBeGreaterThanOrEqual(8);      // nested, with a thin side of its own
    // What wraps what, the frames show: no line.
    expect(layout.edges.some((edge) => edge.kind === "wraps")).toBe(false);
  });

  it("puts a pin nothing fills on its side among the others, with no line", () => {
    const pinned = canvasLayout({ ...input, pinsOf: new Map([["train", ["optimizer", "scheduler"]], ["optimizer", ["model", "clip"]]]) });
    const at = new Map(pinned.nodes.map((item) => [item.id, item]));
    const train = at.get("train")!.pinPoints!;
    expect(train.map((pin) => pin.name).sort()).toEqual(["optimizer", "scheduler"]);
    expect(train.every((pin) => pin.side === "left" || pin.side === "right")).toBe(true);
    expect(new Set(train.map((pin) => `${pin.x} ${pin.y}`)).size).toBe(2);
    // A resource's along its top.
    expect(at.get("optimizer")!.pinPoints!.find((pin) => pin.name === "clip")).toMatchObject({ side: "top" });
    expect(pinned.edges.some((edge) => edge.asked === "scheduler")).toBe(false);
  });

  it("runs what a step needs of another step, or of a hook, from a side to the same side", () => {
    const graph = { ...GRAPH, edges: [...GRAPH.edges, { source: "evaluate", target: "train", kind: "requires", asked: "train" },
      { source: "evaluate", target: "checkpointer", kind: "requires", asked: "checkpointer" }] };
    const linked = canvasLayout({ ...input, graph, pinsOf: new Map([["evaluate", ["train", "checkpointer"]]]) });
    const at = new Map(linked.nodes.map((item) => [item.id, item]));
    for (const provider of ["train", "checkpointer"]) {
      const route = linked.edges.find((edge) => edge.kind === "requires" && edge.source === "evaluate" && edge.target === provider)!.route!;
      const sideOf = (point: Point, id: string) => (Math.abs(point.x - at.get(id)!.x) < 1 ? "left"
        : Math.abs(point.x - at.get(id)!.x - at.get(id)!.width) < 1 ? "right" : "neither");
      expect(sideOf(route[0]!, "evaluate")).not.toBe("neither");
      expect(sideOf(route.at(-1)!, provider)).toBe(sideOf(route[0]!, "evaluate"));
      // Inside every frame round both ends: never out of one and back in.
      const parents = (id: string): string[] => {
        const parent = at.get(id)?.parent;
        return parent ? [parent, ...parents(parent)] : [];
      };
      const shared = parents("evaluate").filter((frame) => parents(provider).includes(frame));
      expect(shared.length).toBeGreaterThan(0);
      for (const frame of shared.map((id) => at.get(id)!)) {
        expect(route.every((point) => point.x > frame.x && point.x < frame.x + frame.width
          && point.y > frame.y && point.y < frame.y + frame.height)).toBe(true);
      }
    }
    expect(at.get("evaluate")!.pinPoints).toHaveLength(2);
  });

  it("gives every line its own circle: in on the top half, out on the bottom half, a spare to drag from, each apart", () => {
    const needs = (source: string, target: string) => ({ source, target, kind: "requires", asked: target });
    const graph = { ...GRAPH, edges: [...GRAPH.edges, needs("evaluate", "train"), needs("logger", "train"), needs("evaluate", "model"),
      needs("evaluate", "checkpointer"), needs("train", "model"), needs("train", "checkpointer")] };
    const wired = canvasLayout({ ...input, graph, pinsOf: new Map([["train", ["optimizer", "model", "checkpointer", "missing"]]]) });
    const at = new Map(wired.nodes.map((item) => [item.id, item]));
    const lines = wired.edges.filter((edge) => edge.kind === "requires");
    for (const item of wired.nodes) {
      const outs = item.outPoints ?? [];
      const links = outs.filter((point) => point.to).map((point) => `${point.to!.consumer}.${point.to!.pin}`).sort();
      expect(links, item.id).toEqual(lines.filter((edge) => edge.target === item.id).map((edge) => `${edge.source}.${edge.asked}`).sort());
      const iteration = item.kind === "step" || (item.kind === "hook" && !item.parent?.startsWith("panel-"));
      if (item.kind === "resource" || iteration) expect(outs.filter((point) => !point.to), item.id).toHaveLength(1);
      const points = [...(item.pinPoints ?? []), ...outs];
      points.forEach((point, index) => points.slice(index + 1).forEach((other) =>
        expect(Math.max(Math.abs(point.x - other.x), Math.abs(point.y - other.y)), item.id).toBeGreaterThanOrEqual(11.5)));
      if (!iteration) continue;
      const middle = (item.kind === "hook" ? headOf(item) : item.height) / 2;
      expect((item.pinPoints ?? []).every((point) => point.y < middle && (point.side === "left" || point.side === "right"))).toBe(true);
      expect(outs.every((point) => point.y > middle && point.y < 2 * middle && (point.side === "left" || point.side === "right"))).toBe(true);
    }
    for (const edge of lines) {
      const out = at.get(edge.target)!.outPoints!.find((point) => point.to?.consumer === edge.source && point.to.pin === edge.asked)!;
      expect(edge.route!.at(-1)).toMatchObject({ x: at.get(edge.target)!.x + out.x, y: at.get(edge.target)!.y + out.y });
    }
  });

  it("takes a key line to an outer hook round the hooks inside it, through none of their bars", () => {
    const wired = canvasLayout({ ...input, graph: { ...GRAPH, edges: [...GRAPH.edges,
      { source: "checkpointer", target: "train", kind: "reads", asked: "loss" }, { source: "train", target: "checkpointer", kind: "reads", asked: "ckpt" }] } });
    const at = new Map(wired.nodes.map((item) => [item.id, item]));
    for (const [source, target] of [["train", "checkpointer"], ["checkpointer", "train"]]) {
      const route = wired.edges.find((edge) => edge.kind === "reads" && edge.source === source && edge.target === target)!.route!;
      for (const inner of ["ema", "logger"].map((id) => at.get(id)!)) {
        for (const [top, bottom] of [[inner.y, inner.y + headOf(inner)], [inner.y + inner.height - FOOT, inner.y + inner.height]] as const) {
          route.slice(1).forEach((point, index) => {
            const from = route[index]!;
            const [left, right] = [Math.min(point.x, from.x), Math.max(point.x, from.x)];
            const [high, low] = [Math.min(point.y, from.y), Math.max(point.y, from.y)];
            expect(left < inner.x + inner.width - 1 && right > inner.x + 1 && high < bottom - 1 && low > top + 1, `${source} through ${inner.id}`).toBe(false);
          });
        }
      }
    }
  });

  it("draws a hook's reads from a step it wraps into its after bar, keys together, always", () => {
    const line = layout.edges.find((edge) => edge.kind === "reads" && edge.target === "logger")!;
    expect(line).toMatchObject({ id: "reads-train-logger", source: "train", keys: ["loss", "lr"], onRequest: false });
    expect(line.whenPointed).toBeUndefined();
    const [train, logger] = [byId.get("train")!, byId.get("logger")!];
    // From the step's bottom into the top of the frame's after bar.
    expect(line.route![0]!.y).toBeCloseTo(train.y + train.height);
    expect(line.route!.at(-1)!.y).toBeCloseTo(logger.y + logger.height - FOOT);
    expect(logger.keyPins).toEqual([expect.objectContaining({ writes: false, keys: ["loss", "lr"], with: "train", y: logger.height - FOOT })]);
  });

  describe("keys passed on", () => {
    const names = ["load", "embed", "attend", "loss", "backward", "update"];
    const read = (reader: string, writer: string, key: string) => ({ source: reader, target: writer, kind: "reads", asked: key });
    const lane = {
      ...GRAPH,
      nodes: [...names.map((name) => node(name, "step", name, name === "update"
        ? { reads: [{ name: "ghost", key: "ghost", label: null }] }
        : name === "attend" ? { writes: [{ name: "attention", key: "attention", label: null }] } : {})),
        node("timer", "hook", "timer", { tier: null })],
      edges: [
        read("embed", "load", "image_batch"),
        read("attend", "load", "image_batch"),
        read("attend", "load", "mask"),
        read("loss", "load", "labels"),
        read("loss", "embed", "patches"),
        read("update", "loss", "grads"),
        read("backward", "load", "scale"),
        read("update", "embed", "lr_scale"),
        read("load", "timer", "started"),
        read("timer", "update", "applied"),
      ],
      setup: [], pre_iteration: [{ node: "timer", method: "pre_iteration_callback" }], post_iteration: [],
      steps: names.map((name) => ({ node: name, method: "step" })),
    } as unknown as ExecutionGraph;
    const drawn = canvasLayout({ ...input, graph: lane, components: [] });
    const at = new Map(drawn.nodes.map((item) => [item.id, item]));
    const lines = drawn.edges.filter((edge) => edge.kind === "reads");
    const line = (writer: string, reader: string) => lines.find((item) => item.source === writer && item.target === reader)!;
    const stepsRight = at.get("load")!.x + at.get("load")!.width;
    const trackOf = (item: CanvasEdge) => Math.max(...item.route!.map((point) => point.x));

    it("draws a line per writer and reader, every key it passes together", () => {
      expect(lines.map((item) => [item.source, item.target, item.keys!.join(", ")]).sort()).toEqual([
        ["embed", "loss", "patches"],
        ["embed", "update", "lr_scale"],
        ["load", "attend", "image_batch, mask"],
        ["load", "backward", "scale"],
        ["load", "embed", "image_batch"],
        ["load", "loss", "labels"],
        ["loss", "update", "grads"],
        ["timer", "load", "started"],
        ["update", "timer", "applied"],
      ]);
    });

    it("goes straight across the gap between steps next to each other, else down a track of its own right of the steps", () => {
      expect(trackOf(line("load", "embed"))).toBeLessThan(stepsRight);
      const tracked = lines.filter((item) => trackOf(item) > stepsRight);
      expect(tracked.length).toBe(lines.length - 1);
      const span = (item: CanvasEdge) => [item.route![0]!.y, item.route!.at(-1)!.y];
      for (const a of tracked) {
        for (const b of tracked) {
          const [[a0, a1], [b0, b1]] = [span(a), span(b)];
          if (a !== b && a0! <= b1! && b0! <= a1!) expect(trackOf(a), `${a.id} and ${b.id}`).not.toBe(trackOf(b));
        }
      }
      // The shorter nearer the steps.
      expect(trackOf(line("load", "loss"))).toBeGreaterThan(trackOf(line("load", "attend")));
      expect(overlaps(lines.map((item) => item.route!))).toBe(0);
    });

    it("leaves from a pin at its writer's bottom and arrives at a pin on its reader's top, right of the middle, each apart", () => {
      for (const item of lines) {
        const [writer, reader] = [at.get(item.source)!, at.get(item.target)!];
        const [first, last] = [item.route![0]!, item.route!.at(-1)!];
        if (writer.kind === "step") expect(first.y).toBeCloseTo(writer.y + writer.height);
        else expect(first.y).toBeCloseTo(writer.y + headOf(writer));         // a hook writes under its before bar
        if (reader.kind === "step") expect(last.y).toBeCloseTo(reader.y);
        else expect(last.y).toBeCloseTo(reader.y + reader.height - FOOT); // and reads on its after bar
        expect(first.x).toBeGreaterThan(writer.kind === "step" ? writer.x + writer.width / 2 : 0);
      }
      for (const name of names) {
        const pins = at.get(name)!.keyPins ?? [];
        for (const writes of [true, false]) {
          const xs = pins.filter((pin) => pin.writes === writes).map((pin) => pin.x);
          expect(new Set(xs).size, name).toBe(xs.length);
        }
      }
    });

    it("pins a key read that nothing writes (red), and keys written that nothing reads, with no line", () => {
      expect(at.get("update")!.keyPins).toContainEqual(expect.objectContaining({ writes: false, keys: ["ghost"], missing: true }));
      expect(at.get("attend")!.keyPins).toContainEqual(expect.objectContaining({ writes: true, keys: ["attention"] }));
      expect(lines.some((item) => item.keys!.includes("ghost") || item.keys!.includes("attention"))).toBe(false);
    });

    it("does not say that nothing writes a key while what a component writes is not known", () => {
      const nodes = lane.nodes.map((item) => (item.name === "loss" ? { ...item, keys_unknown: "its keys need a setting" } : item));
      const pins = canvasLayout({ ...input, graph: { ...lane, nodes } as never }).nodes.find((item) => item.id === "update")!.keyPins!;
      const ghost = pins.find((pin) => pin.keys.includes("ghost"))!;
      expect(ghost.missing).toBeUndefined();
      expect(keyTip(ghost).lines).toEqual(["what writes it is not known yet"]);
    });

    it("makes a gap between steps as tall as the lines leaving and reaching there need", () => {
      const steps = names.map((name) => at.get(name)!);
      const gaps = steps.slice(1).map((step, index) => step.y - steps[index]!.y - steps[index]!.height);
      expect(Math.max(...gaps)).toBeGreaterThan(Math.min(...gaps));
    });
  });

  describe("the same keys read by several components", () => {
    const read = (reader: string, writer: string, key: string) => ({ source: reader, target: writer, kind: "reads", asked: key });
    const drawnOf = (steps: string[], hooks: string[], edges: object[]) => {
      const graph = { ...GRAPH, edges, setup: [], post_iteration: [],
        nodes: [...steps.map((name) => node(name, "step")), ...hooks.map((name) => node(name, "hook", name, { tier: null }))],
        pre_iteration: hooks.map((name) => ({ node: name, method: "pre_iteration_callback" })),
        steps: steps.map((name) => ({ node: name, method: "step" })) } as unknown as ExecutionGraph;
      const drawn = canvasLayout({ ...input, graph, components: [] });
      const at = new Map(drawn.nodes.map((item) => [item.id, item]));
      return { at, lines: drawn.edges.filter((edge) => edge.kind === "reads"),
        written: (name: string) => (at.get(name)!.keyPins ?? []).filter((pin) => pin.writes) };
    };
    const lineTo = (lines: CanvasEdge[], reader: string) => lines.find((edge) => edge.target === reader)!;
    const both = (reader: string) => [read(reader, "load", "image"), read(reader, "load", "mask")];

    it("are one pin and one line, which splits off to each of the steps reading them", () => {
      const { lines, written } = drawnOf(["load", "a", "b", "c", "d"], [], [...both("b"), ...both("d"), ...both("c"), read("a", "load", "image")]);
      expect(written("load").map((pin) => [pin.keys.join(", "), pin.with]).sort()).toEqual([["image, mask", "b, c, d"], ["image", "a"]]);
      const [b, c, d] = ["b", "c", "d"].map((reader) => lineTo(lines, reader).route!);
      // Down one track, each leaving it at its step; the nearest first.
      expect(sharedLength(b!, d!)).toBeGreaterThan(50);
      expect(sharedLength(c!, d!)).toBeGreaterThan(sharedLength(b!, d!));
      // The reader of fewer keys has a line of its own, on none of the others.
      const a = lineTo(lines, "a");
      expect(a.bundle).toBeUndefined();
      for (const other of [b!, c!, d!]) expect(overlaps([a.route!, other])).toBe(0);
    });

    it("run together to hooks round one another too, then each into its own", () => {
      const { at, lines, written } = drawnOf(["load"], ["outer", "middle", "inner"], ["outer", "middle", "inner"].flatMap(both));
      expect(written("load")).toEqual([expect.objectContaining({ keys: ["image", "mask"], with: "inner, middle, outer" })]);
      for (const hook of ["outer", "middle", "inner"]) {
        const box = at.get(hook)!;
        expect(lineTo(lines, hook).route!.at(-1)!.y).toBeCloseTo(box.y + box.height - FOOT);
      }
      const [outer, middle] = [lineTo(lines, "outer").route!, lineTo(lines, "middle").route!];
      expect(sharedLength(outer, middle)).toBeGreaterThan(LINE_GAP * 2);
      expect(crossings(lines.map((edge) => edge.route!))).toBe(0);
    });

    it("are one line still when a step, the innermost hook and an outer one read them", () => {
      const { lines, written } = drawnOf(["load", "a", "b"], ["outer", "middle", "inner"], ["a", "b", "inner", "outer"].flatMap(both));
      expect(written("load")).toEqual([expect.objectContaining({ with: "a, b, inner, outer" })]);
      const [b, inner, outer] = ["b", "inner", "outer"].map((reader) => lineTo(lines, reader).route!);
      for (const [one, other] of [[b!, inner!], [inner!, outer!]] as const) expect(sharedLength(one, other)).toBeGreaterThan(50);
      expect(crossings(lines.map((edge) => edge.route!))).toBe(0);
    });

    it("draw what they share once, and a line pointed at alone all of it", () => {
      const { lines } = drawnOf(["load", "a", "b", "c"], [], [...both("b"), ...both("c")]);
      const wires = new Map(lines.map((edge) => [edge.id, { points: edge.route!, pinched: false }]));
      const [first, second] = lines as [CanvasEdge, CanvasEdge];
      const shared = sharedLength(first.route!, second.route!);
      expect(drawnBefore(lines, wires, () => "not")).toEqual(new Map([[second.id, shared]]));
      expect(overlaps([first.route!, routeAfter(second.route!, shared)])).toBe(0);
      expect(drawnBefore(lines, wires, (id) => id).size).toBe(0);
    });
  });

  describe("edges routed apart", () => {
    const needs = (source: string, target: string) => ({ source, target, kind: "requires", asked: target });
    const routedIn = (graph: ExecutionGraph) => {
      const drawn = canvasLayout({ ...input, graph, components: [] });
      return { drawn, routed: drawn.edges.filter((edge) => edge.route), at: new Map(drawn.nodes.map((item) => [item.id, item])) };
    };
    const lane = (steps: string[], hooks: string[], resources: string[], edges: object[]) =>
      ({
        ...GRAPH,
        nodes: [...steps.map((name) => node(name, "step")), ...hooks.map((name) => node(name, "hook", name, { tier: null })), ...resources.map((name) => node(name, "resource"))],
        edges,
        setup: [], post_iteration: [],
        pre_iteration: hooks.map((name) => ({ node: name, method: "pre_iteration_callback" })),
        steps: steps.map((name) => ({ node: name, method: "step" })),
      }) as unknown as ExecutionGraph;
    const busy = lane(["s0", "s1", "s2", "s3"], ["h"], ["r0", "r1", "r2", "r3", "r4"], [
      needs("r0", "r1"), needs("r1", "r2"), needs("r3", "r2"), needs("r0", "r4"), needs("r3", "r4"),
      needs("s0", "r0"), needs("s0", "r3"), needs("s1", "r1"), needs("s2", "r2"), needs("s3", "r4"), needs("h", "r1"),
      { source: "s3", target: "r2", kind: "reads", asked: "stats" },
    ]);
    const inside = (point: Point, box: { x: number; y: number; width: number; height: number }) =>
      point.x > box.x + 0.5 && point.x < box.x + box.width - 0.5 && point.y > box.y + 0.5 && point.y < box.y + box.height - 0.5;

    it("gives every edge in a panel, and from the iteration up to one, a route of its own", () => {
      const { routed } = routedIn(busy);
      expect(routed.map((edge) => edge.id).sort()).toEqual([
        "requires-h-r1-r1", "requires-r0-r1-r1", "requires-r0-r4-r4", "requires-r1-r2-r2",
        "requires-r3-r2-r2", "requires-r3-r4-r4", "requires-s0-r0-r0", "requires-s0-r3-r3", "requires-s1-r1-r1",
        "requires-s2-r2-r2", "requires-s3-r4-r4",
      ]);
      expect(overlaps(routed.map((edge) => edge.route!))).toBe(0);
    });

    it("starts each route on its source's side and ends it on its target's, through no other box", () => {
      const { routed, at } = routedIn(busy);
      const boxes = [...at.values()].filter((item) => item.kind === "step" || item.kind === "resource");
      for (const edge of routed) {
        const [first, last] = [edge.route![0]!, edge.route!.at(-1)!];
        const onSide = (point: Point, id: string) => {
          const box = at.get(id)!;
          const x = point.x >= box.x - 0.5 && point.x <= box.x + box.width + 0.5;
          const y = point.y >= box.y - 0.5 && point.y <= box.y + box.height + 0.5;
          return x && y && !inside(point, box);
        };
        expect(onSide(first, edge.source) && onSide(last, edge.target), edge.id).toBe(true);
        // Along each segment, sampled: never inside a box other than its ends.
        edge.route!.slice(1).forEach((point, index) => {
          const from = edge.route![index]!;
          for (let t = 0.05; t < 1; t += 0.05) {
            const sample = { x: from.x + (point.x - from.x) * t, y: from.y + (point.y - from.y) * t };
            for (const box of boxes) {
              if (box.id !== edge.source && box.id !== edge.target) expect(inside(sample, box), `${edge.id} through ${box.id}`).toBe(false);
            }
          }
        });
      }
    });

    it("keeps lines running alongside each other well apart", () => {
      const { routed } = routedIn(busy);
      const runs = routed.flatMap((edge) => edge.route!.slice(1).map((b, index) => ({ id: edge.id, a: edge.route![index]!, b })));
      for (const [index, u] of runs.entries()) {
        for (const v of runs.slice(index + 1)) {
          const across = (run: typeof u) => Math.abs(run.a.y - run.b.y) < 0.5;
          if (u.id === v.id || across(u) !== across(v)) continue;
          const [along, off] = across(u) ? (["x", "y"] as const) : (["y", "x"] as const);
          const shared = Math.min(Math.max(u.a[along], u.b[along]), Math.max(v.a[along], v.b[along]))
            - Math.max(Math.min(u.a[along], u.b[along]), Math.min(v.a[along], v.b[along]));
          if (shared > 10) expect(Math.abs(u.a[off] - v.a[off]), `${u.id} and ${v.id}`).toBeGreaterThanOrEqual(LINE_GAP - 0.5);
        }
      }
    });

    it("draws no crossing where none is needed: one step needing several, or a chain", () => {
      const fan = routedIn(lane(["s"], [], ["a", "b", "c"], [needs("s", "a"), needs("s", "b"), needs("s", "c")]));
      expect(crossings(fan.routed.map((edge) => edge.route!))).toBe(0);
      const chain = routedIn(lane(["s"], [], ["a", "b", "c", "d"], [needs("a", "b"), needs("b", "c"), needs("c", "d")]));
      expect(chain.routed).toHaveLength(3);
      expect(crossings(chain.routed.map((edge) => edge.route!))).toBe(0);
      expect(chain.at.get("d")!.y + chain.at.get("d")!.height).toBeLessThan(chain.at.get("a")!.y);
    });

    it("reaches a component with a box under it up the panel's margin", () => {
      const { routed, at } = routedIn(lane(["s"], [], ["a", "b"], [needs("a", "b"), needs("s", "b")]));
      const route = routed.find((edge) => edge.id === "requires-s-b-b")!.route!;
      const panel = at.get("panel-own")!;
      expect(route.some((point) => point.x < panel.x + panel.width && point.x > at.get("b")!.x + at.get("b")!.width && point.y > at.get("b")!.y)).toBe(true);
      expect(overlaps(routed.map((edge) => edge.route!))).toBe(0);
    });
  });

  it("sizes a box for its whole name", () => {
    expect(boxWidth("a")).toBe(170);
    expect(boxWidth("gmm_object_patch_generator")).toBeGreaterThan("gmm_object_patch_generator".length * 7);
    expect(boxWidth("x".repeat(200))).toBe(340);
    expect(tierTitle("outermost")).toBe("Outermost tier");
  });

  test("a name too long for the widest box is given its lines, so that nothing under it is cut", () => {
    const heightOf = (label: string) => canvasLayout({ graph: { ...GRAPH, nodes: [...GRAPH.nodes, node(label, "resource")] }, base: SESSION,
      sessionFile: FILE, components: COMPONENTS, files: undefined, changed: [] }).nodes.find(({ id }) => id === label)!.height;
    expect(heightOf("x".repeat(80))).toBeGreaterThan(heightOf("backbone_with_head"));
    expect(heightOf("backbone_with_head")).toBe(heightOf("net"));
  });

  it("knows the other sessions a shared file reaches, and a change's scope", () => {
    expect(sessionsSharing(FILES, SHARED, FILE)).toEqual(["configs/large.yaml"]);
    const scopes = { optimizer: "shared" as const };
    expect([scopeOf(scopes, "optimizer.lr"), scopeOf(scopes, "optimizer_b.lr"), scopeOf(scopes, "train.clip")]).toEqual([
      "shared",
      "this_session",
      "this_session",
    ]);
  });
});

const VIEW = {
  path: FILE, sha256: "s1", text: "",
  sources: [
    { path: FILE, sha256: "s1", included_by: null },
    { path: SHARED, sha256: "s2", included_by: FILE },
  ],
  session: SESSION, components: COMPONENTS, problems: [], launch_problems: [],
};

const posted = (sent: (Sent & { url: URL })[], path: string) => sent.filter((item) => item.method === "POST" && item.url.pathname === path);

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | Promise<Response> | undefined) {
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url, sent)));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, sent: bridge.sent };
}

function bridge(graph: Response | (() => Response) = () => json(GRAPH)) {
  let saved = false;
  return (url: URL, sent: Sent): Response | undefined => {
    if (url.pathname === `/api/v1/configs/${FILE}`) return json(VIEW);
    if (url.pathname === `/api/v1/sessions/${FILE}/execution-graph`) return typeof graph === "function" ? graph() : graph;
    if (url.pathname === "/api/v1/config-graph") return json(FILES);
    if (url.pathname === "/api/v1/catalog/components" || url.pathname === "/api/v1/catalog/roles") return json([]);
    if (url.pathname === "/api/v1/configs/resolve") return json({ ...VIEW, conflict: false });
    if (url.pathname === "/api/v1/session-edits/plan") {
      const body = sent.body as { changes: { scope: string }[] };
      if (body.changes.some((change) => change.scope === "this_session" && saved === false && body.changes.length > 1))
        return json({ code: "invalid", message: "refused", problems: [] }, 422);
      return json({
        placed: body.changes.map((_, change) => ({ change, file: SHARED, shared_with: ["configs/large.yaml", "missions/sweep.yaml"] })),
        would_write: [{ path: SHARED, text: "optimizer:\n  lr: 1e-3\n" }],
        problems: [],
        checks: [{ session: FILE, problems: [] }, { session: "configs/large.yaml", problems: ["lr is too large"] }],
        saveable: true, writable: true,
      });
    }
    if (url.pathname === "/api/v1/session-edits" && sent.method === "POST") {
      saved = true;
      return json([{ path: SHARED, sha256: "s3" }], 201);
    }
    return undefined;
  };
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

/** A node of the canvas: React Flow shows a node once it has measured it,
 * which jsdom cannot (the browser flows check it is seen); its chunk is
 * loaded on first use. */
const canvasNode = (name: string) => screen.findByLabelText(`Open ${name}`, { selector: "button" }, { timeout: 4000 });

test("a shared value changed for every session sharing it is reviewed, checked and saved", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, bridge());
  fireEvent.click(await canvasNode("optimizer"));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getAllByText(`from ${SHARED}`).length).toBeGreaterThan(0);      // the entry, and its value
  fireEvent.click(within(dialog).getByRole("button", { name: "Edit the shared file" }));
  expect(within(dialog).getByText("configs/large.yaml")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("optimizer.lr"), { target: { value: "1e-3" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));

  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText("optimizer.lr")).toBeTruthy();
  expect(await within(changes).findByText("configs/large.yaml: lr is too large")).toBeTruthy();
  expect(within(changes).getByText(/3 sessions/)).toBeTruthy();
  expect(posted(sent, "/api/v1/session-edits/plan").at(-1)?.body).toEqual({
    session_file: FILE,
    sources: [{ path: FILE, sha256: "s1" }, { path: SHARED, sha256: "s2" }],
    changes: [{ override: { path: "optimizer.lr", value: { text: "1e-3", tag: "float" } }, scope: "shared" }],
  });
  fireEvent.click(within(changes).getByLabelText("Show source"));
  expect(within(changes).getByText(/lr: 1e-3/)).toBeTruthy();

  fireEvent.click(within(changes).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
}, 15_000);

test("a change is this session's unless asked, and undone or discarded from the review", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, bridge());
  fireEvent.click(await canvasNode("train"));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByText("A change here applies to")).toBeNull();      // its own entry
  fireEvent.change(within(dialog).getByLabelText("train.clip"), { target: { value: "2.0" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText(/this session/)).toBeTruthy();
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits/plan").length).toBeGreaterThan(0));
  expect((posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: { scope: string }[] }).changes[0]!.scope).toBe("this_session");
  fireEvent.click(within(changes).getByRole("button", { name: "Undo train.clip" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());

  fireEvent.click(await canvasNode("Session settings"));
  const settings = await screen.findByRole("dialog");
  fireEvent.change(within(settings).getByLabelText("session_config.components_package"), { target: { value: "other" } });
  fireEvent.click(within(settings).getByRole("button", { name: "Done" }));
  fireEvent.click(within(await screen.findByRole("region", { name: "Changes" })).getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
  expect(posted(sent, "/api/v1/session-edits")).toHaveLength(0);
}, 15_000);

test("one bar says which session it is and launches it; the legend shows when asked", async () => {
  renderAt(`/sessions/${FILE}`, bridge());
  const bar = await screen.findByLabelText("Session bar");
  expect(within(bar).getByText(FILE)).toBeTruthy();
  expect(within(bar).getByRole("button", { name: "Launch" })).toBeTruthy();
  expect(
    within(bar).getByRole("link", { name: "Edit as fields" }),
  ).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Legend" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Legend" }));
  expect(await screen.findByLabelText("Legend")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide legend" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Hide legend" })).toBeNull(),
  );
}, 15_000);

test("a session launched by itself links its generated mission and launches from its bar", async () => {
  const answer = bridge();
  let generated: string[] = [];
  renderAt(`/sessions/${FILE}`, (url, sent) => url.pathname === "/api/v1/mission-files"
    ? json({ items: [], generated_mission_files: generated }) : answer(url, sent));
  const bar = await screen.findByLabelText("Session bar");
  expect(within(bar).queryByRole("link", { name: "Its generated mission and launches" })).toBeNull();
  cleanup();

  generated = [FILE];
  renderAt(`/sessions/${FILE}`, (url, sent) => url.pathname === "/api/v1/mission-files"
    ? json({ items: [], generated_mission_files: generated }) : answer(url, sent));
  const link = await within(await screen.findByLabelText("Session bar")).findByRole("link", { name: "Its generated mission and launches" });
  expect(link.getAttribute("href")).toBe(`/missions/${FILE}`);
}, 15_000);

test("a component the session does not write is edited as any other: its first value writes it from its defaults", async () => {
  const answer = bridge(() => json({ ...GRAPH, nodes: GRAPH.nodes.map((item) =>
    item.name === "logger" ? { ...item, default_config: { call_every: 10 }, keys_unknown: "self.total is there only once built" } : item) }));
  const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/catalog/components"
    ? json([{ ...catalogEntry("console_logger", "hook", "framework"),
      config_schema: { type: "object", properties: { call_every: { type: "integer" } } } }])
    : answer(url, request));
  fireEvent.click(await canvasNode("logger"));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/Not written to a file yet; the first change writes it/)).toBeTruthy();
  expect(within(dialog).queryByText(/framework default/i)).toBeNull();
  expect(within(dialog).getByText(/is there only once built/)).toBeTruthy();
  const field = await within(dialog).findByLabelText("logger.call_every");
  expect((field as HTMLInputElement).value).toBe("10");
  fireEvent.change(field, { target: { value: "5" } });
  // Its entry, from the values it had, then the value set under it.
  await waitFor(() => expect((posted(sent, "/api/v1/configs/resolve").at(-1)?.body as { overrides: unknown[] }).overrides).toEqual([
    { path: "logger", value_yaml: JSON.stringify({ call_every: 10 }) },
    { path: "logger.call_every", value: { text: "5", tag: "int" } },
  ]));
}, 15_000);

test("a component the session does not write has its pins; wiring one writes it first", async () => {
  const answer = editingBridge();
  const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/catalog/components"
    ? json([
      catalogEntry("train_step", "step", "project", [{ name: "optimizer", kind: "resource" }]),
      catalogEntry("console_logger", "hook", "framework", [{ name: "optimizer", kind: "resource" }]),
    ])
    : answer(url, request));
  await canvasNode("logger");
  // The legend says what each wire's look means.
  fireEvent.click(screen.getByRole("button", { name: "Legend" }));
  const legend = await screen.findByLabelText("Legend");
  expect(within(legend).getByText("filled automatically by the component of its name")).toBeTruthy();
  expect(within(legend).queryByText("needs")).toBeNull();
  fireEvent.click(await screen.findByLabelText("Pin logger.optimizer"));
  const pin = await screen.findByRole("dialog", { name: "logger needs optimizer" });
  const row = within(pin).getAllByRole("row").find((item) => item.textContent?.startsWith("model"))!;
  fireEvent.click(within(row).getByRole("button", { name: "This component only" }));
  await waitFor(() => expect((posted(sent, "/api/v1/configs/resolve").at(-1)?.body as { overrides: { path: string }[] }).overrides
    .map((item) => item.path)).toEqual(["logger", "logger.dependency_bindings.optimizer"]));
}, 20_000);

test("the card of a component the session added by itself says what needs it, and offers something else for it", async () => {
  const answer = bridge(() => json({ ...GRAPH, edges: [...GRAPH.edges,
    { ...GRAPH.edges[0]!, kind: "requires", source: "optimizer", target: "logger", asked: "logger" }] }));
  const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/catalog/components"
    ? json([catalogEntry("adam", "resource", "project"), catalogEntry("console_logger", "hook", "framework")]) : answer(url, request));
  fireEvent.click(await canvasNode("logger"));
  const card = await screen.findByRole("dialog");
  const needed = within(card).getByRole("group", { name: "Needed by" });
  expect(needed.textContent).toContain("optimizer needs it.");
  fireEvent.click(within(needed).getByRole("button", { name: "Use something else for optimizer" }));

  expect(await screen.findByRole("dialog", { name: "optimizer needs logger" })).toBeTruthy();
  expect(posted(sent, "/api/v1/configs/resolve")).toEqual([]);      // nothing is changed until something is chosen
}, 15_000);

test("a graph that cannot be planned says why", async () => {
  renderAt(`/sessions/${FILE}`, bridge(() => json({ code: "project_code_failed", message: "importing project.components failed", problems: [] }, 422)));
  expect(await screen.findByText("importing project.components failed")).toBeTruthy();
}, 15_000);

const DESCRIBED = { required: ["components_package", "rng_seed", "sessions_dir"], optional: { device: "cpu" }, run_length: ["max_iterations", "epochs"] };

/** The bridge, also describing a session_config. */
function describing(answer = bridge()) {
  return (url: URL, sent: Sent) => (url.pathname === "/api/v1/session-config" ? json(DESCRIBED) : answer(url, sent));
}

test("a component is shared in the campaign or across campaigns, a shared one copied here, reviewed and saved", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, bridge());
  fireEvent.click(await canvasNode("train"));
  let dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByRole("button", { name: "Copy to this session" })).toBeNull();      // its own entry
  fireEvent.click(within(dialog).getByRole("button", { name: "Share globally" }));
  expect(within(dialog).getByText(/shared globally when saved/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "undo" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Share in campaign" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));

  fireEvent.click(await canvasNode("optimizer"));
  dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByRole("button", { name: "Share in campaign" })).toBeNull();        // shared already
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy to this session" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));

  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText(/shared in its campaign/)).toBeTruthy();
  expect(within(changes).getByText(/copied to this session/)).toBeTruthy();
  await waitFor(() =>
    expect(posted(sent, "/api/v1/session-edits/plan").at(-1)?.body).toEqual({
      session_file: FILE,
      sources: [{ path: FILE, sha256: "s1" }, { path: SHARED, sha256: "s2" }],
      changes: [{ kind: "share_component", entry: "train", level: "campaign" }, { kind: "stop_taking_component", entry: "optimizer" }],
    }),
  );
  fireEvent.click(within(changes).getByRole("button", { name: "Undo moving optimizer" }));
  await waitFor(() =>
    expect((posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: unknown[] }).changes).toEqual([
      { kind: "share_component", entry: "train", level: "campaign" },
    ]),
  );
  fireEvent.click(within(changes).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1));
  expect((posted(sent, "/api/v1/session-edits")[0]!.body as { changes: unknown[] }).changes).toEqual([
    { kind: "share_component", entry: "train", level: "campaign" },
  ]);
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
}, 15_000);

test("the session settings offer what a session_config may hold: how long it runs, to be filled in", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, describing());
  fireEvent.click(await canvasNode("Session settings"));
  const settings = await screen.findByRole("dialog");
  expect(await within(settings).findByRole("button", { name: "+ epochs" })).toBeTruthy();
  // With a default: a field, the default greyed out.
  expect(within(settings).getByLabelText("session_config.device").getAttribute("placeholder")).toBeTruthy();
  expect(within(settings).queryByRole("button", { name: "+ rng_seed" })).toBeNull();      // required: no default to offer
  // Asked for, an empty field: nothing written until a value is typed.
  fireEvent.click(within(settings).getByRole("button", { name: "+ max_iterations" }));
  const iterations = await within(settings).findByLabelText("session_config.max_iterations");
  expect(posted(sent, "/api/v1/session-edits/plan")).toHaveLength(0);
  fireEvent.change(iterations, { target: { value: "1000" } });
  fireEvent.blur(iterations);
  fireEvent.click(within(settings).getByRole("button", { name: "Done" }));
  await screen.findByRole("region", { name: "Changes" });
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits/plan").length).toBeGreaterThan(0));
  await waitFor(() =>
    expect((posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: unknown[] }).changes).toEqual([
      { override: { path: "session_config.max_iterations", value: { text: "1000", tag: "int" } }, scope: "this_session" },
    ]),
  );
}, 15_000);

test("the session settings offer how long it runs as the edit has it, not as the saved file has it", async () => {
  // Saved: it runs for 10 iterations. The edit removes them, so it says how long it runs no more.
  const settingsOf = (lengths: [string, ReturnType<typeof scalar>][]) => mapping([
    ["session_config", mapping([["components_package", scalar("project.components", "str")], ...lengths])],
    ["optimizer", mapping([["lr", scalar("3e-4", "float", SHARED)]])],
    ["train", mapping([["clip", scalar("1.0", "float")]])],
    ["evaluate", mapping([])],
  ]) as never;
  const saved = { ...VIEW, session: settingsOf([["max_iterations", scalar("10", "int")]]) };
  const edited = { ...VIEW, session: settingsOf([]), conflict: false };
  const base = describing();
  renderAt(`/sessions/${FILE}`, (url, sent) => {
    if (url.pathname === `/api/v1/configs/${FILE}`) return json(saved);
    if (url.pathname === "/api/v1/configs/resolve") return json(edited);
    return base(url, sent);
  });
  fireEvent.click(await canvasNode("Session settings"));
  const settings = await screen.findByRole("dialog");
  expect(await within(settings).findByLabelText("session_config.max_iterations")).toBeTruthy();
  // Saved, it gives one: the other is not offered.
  expect(within(settings).queryByRole("button", { name: "+ epochs" })).toBeNull();

  fireEvent.click(within(settings).getByRole("button", { name: "remove session_config.max_iterations" }));

  expect(await within(settings).findByRole("button", { name: "+ max_iterations" })).toBeTruthy();
  expect(within(settings).getByRole("button", { name: "+ epochs" })).toBeTruthy();
}, 15_000);

/** A component the edit adds to the graph (drawn only from the edit's graph, or once saved). */
const WITH_PROBE = { ...GRAPH, nodes: [...GRAPH.nodes, node("probe", "hook", "probe_hook", { tier: "default" })] };

/** The bridge for a save: the edit's graph draws `probe`; once saved, the session's view and graph are
 * read again only when `reread` lets them (or answered by `failed` first, once each, when given). */
function savingBridge(reread: Promise<void>, failed?: Response) {
  let saved = false;
  let failing = failed !== undefined;
  const base = describing();
  return (url: URL, sent: Sent): Response | Promise<Response> | undefined => {
    if (url.pathname === "/api/v1/session-edits/execution-graph") return json(WITH_PROBE);
    if (url.pathname === "/api/v1/session-edits" && sent.method === "POST") saved = true;
    const after = (answer: () => Response) => reread.then(() => {
      if (failing && url.pathname.endsWith("/execution-graph")) { failing = false; return failed!.clone(); }
      return answer();
    });
    if (saved && url.pathname === `/api/v1/configs/${FILE}`) return after(() => json(VIEW));
    if (saved && url.pathname === `/api/v1/sessions/${FILE}/execution-graph`) return after(() => json(WITH_PROBE));
    return base(url, sent);
  };
}

/** Edit the session settings so the Changes window opens, and wait for the edit's graph to be drawn. */
async function editAndSeeProbe() {
  fireEvent.click(await canvasNode("Session settings"));
  const settings = await screen.findByRole("dialog");
  fireEvent.click(await within(settings).findByRole("button", { name: "+ max_iterations" }));
  const iterations = await within(settings).findByLabelText("session_config.max_iterations");
  fireEvent.change(iterations, { target: { value: "1000" } });
  fireEvent.blur(iterations);
  fireEvent.click(within(settings).getByRole("button", { name: "Done" }));
  await canvasNode("probe");
  const changes = await screen.findByRole("region", { name: "Changes" });
  await waitFor(() => expect((within(changes).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false));
  return changes;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 600));

test("a saved edit stays drawn until the saved session is read again, then its changes are gone", async () => {
  let reread!: () => void;
  const { sent } = renderAt(`/sessions/${FILE}`, savingBridge(new Promise((resolve) => { reread = resolve; })));
  const changes = await editAndSeeProbe();
  fireEvent.click(within(changes).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1));
  await tick();
  // Saved, the session not read again yet: the edit is still drawn, its Changes waiting.
  expect(screen.getByLabelText("Open probe", { selector: "button" })).toBeTruthy();
  expect((within(changes).getByRole("button", { name: "Discard" }) as HTMLButtonElement).disabled).toBe(true);
  reread();
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
  expect(screen.getByLabelText("Open probe", { selector: "button" })).toBeTruthy();
  expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1);
}, 15_000);

test("a saved session that cannot be read again keeps the edit drawn until it is read again", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`,
    savingBridge(Promise.resolve(), json({ code: "internal", message: "busy", problems: [] }, 500)));
  const changes = await editAndSeeProbe();
  fireEvent.click(within(changes).getByRole("button", { name: "Save" }));
  const failed = await within(changes).findByText("Saved, but the session could not be read again", {}, { timeout: 4000 });
  expect(failed).toBeTruthy();
  expect(screen.getByLabelText("Open probe", { selector: "button" })).toBeTruthy();
  expect((within(changes).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(changes).getByRole("button", { name: "Read again" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
  expect(screen.getByLabelText("Open probe", { selector: "button" })).toBeTruthy();
  expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1);
}, 15_000);

describe("the canvas's status", () => {
  const status = (said: string) => screen.findByRole("button", { name: `Errors and warnings: ${said}` }, { timeout: 4000 });
  const list = () => screen.findByRole("region", { name: "Errors and warnings" });
  const faultyGraph = () => json({ ...GRAPH, nodes: GRAPH.nodes.map((item) =>
    item.name === "optimizer" ? { ...item, config_problem: "optimizer.lr must be a float" } : item) });

  test("a session with nothing wrong shows a green tick, its list folded until clicked", async () => {
    renderAt(`/sessions/${FILE}`, bridge());
    const icon = await status("no errors or warnings");
    expect(screen.queryByRole("region", { name: "Errors and warnings" })).toBeNull();
    fireEvent.click(icon);
    expect(within(await list()).getByText("Nothing to fix")).toBeTruthy();
    fireEvent.click(icon);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Errors and warnings" })).toBeNull());
  }, 15_000);

  test("an error shows the error sign; its list names the component, which opens its card", async () => {
    renderAt(`/sessions/${FILE}`, bridge(faultyGraph));
    fireEvent.click(await status("1 error"));
    const optimizer = within(await list()).getByRole("group", { name: "optimizer: errors" });
    expect(within(optimizer).getByText("optimizer.lr must be a float")).toBeTruthy();
    fireEvent.click(within(optimizer).getByRole("button", { name: "optimizer" }));
    expect(within(await screen.findByRole("dialog")).getByLabelText("optimizer.lr")).toBeTruthy();
  }, 15_000);

  test("a deprecated setting is a warning, marked on its component, never something to fix", async () => {
    const said = "log_every is deprecated: use call_every";
    renderAt(`/sessions/${FILE}`, bridge(() => json({ ...GRAPH, nodes: GRAPH.nodes.map((item) =>
      item.name === "optimizer" ? { ...item, config_deprecations: [said] } : item) })));
    fireEvent.click(await status("1 warning"));
    const optimizer = within(await list()).getByRole("group", { name: "optimizer: warnings" });
    expect(within(optimizer).getByText(said)).toBeTruthy();
    expect(screen.getByText("deprecated setting").closest("[title]")?.getAttribute("title")).toBe(said);
    expect(screen.queryByText("needs fixing")).toBeNull();
  }, 15_000);

  const keys = "context_writes() (proj/loss.py, line 12) uses self.total, which is not there before the component is built.";
  const pending = "It reads 'loss', and what train writes is not known yet.";
  const unknownKeys = (at_launch: boolean) => bridge(() => json({ ...GRAPH, nodes: GRAPH.nodes.map((item) =>
    item.name === "train" ? { ...item, keys_unknown: keys, keys_at_launch: at_launch }
      : item.name === "evaluate" ? { ...item, order_unknown: pending } : item) }));

  test("a step whose keys are not known is a warning saying why, on its card too; the step waiting for it is not numbered", async () => {
    renderAt(`/sessions/${FILE}`, unknownKeys(false));
    fireEvent.click(await status("1 warning"));
    const train = within(await list()).getByRole("group", { name: "train: warnings" });
    expect(within(train).getByText(keys)).toBeTruthy();
    expect(screen.getByText("keys unknown").closest("[title]")?.getAttribute("title")).toBe(keys);
    expect(screen.getByText("order pending", { selector: "span" }).closest("[title]")?.getAttribute("title")).toBe(pending);
    fireEvent.click(within(train).getByRole("button", { name: "train" }));
    const card = within(await screen.findByRole("dialog")).getByRole("alert");
    expect(within(card).getByText("Not all it reads and writes is known yet")).toBeTruthy();
    expect(within(card).getByText(keys)).toBeTruthy();
  }, 15_000);

  test("keys a launch's settings decide are nothing wrong, only not checked yet", async () => {
    renderAt(`/sessions/${FILE}`, unknownKeys(true));
    fireEvent.click(await status("no errors or warnings"));
    expect(within(await list()).getByRole("group", { name: "train: not checked" })).toBeTruthy();
  }, 15_000);

  test("deprecated code is a warning, marked on its component and said in its card", async () => {
    const said = "Train.context_reads() is deprecated: define reads(cls, cfg)";
    renderAt(`/sessions/${FILE}`, bridge(() => json({ ...GRAPH, nodes: GRAPH.nodes.map((item) =>
      item.name === "train" ? { ...item, code_deprecations: [said] } : item) })));
    fireEvent.click(await status("1 warning"));
    expect(screen.getByText("deprecated code").closest("[title]")?.getAttribute("title")).toBe(said);
    fireEvent.click(within(await list()).getByRole("button", { name: "train" }));
    expect(within(await screen.findByRole("dialog")).getByText(`${said}.`)).toBeTruthy();
  }, 15_000);

  test("a checkpoint import whose checkpoint is not there yet is only a warning", async () => {
    const problem = "import_components.model[0]: no checkpoint named first yet";
    renderAt(`/sessions/${FILE}`, bridge(() => json({ ...GRAPH, import_previews: [
      { entry: "import_components.model[0]", path: ["import_components", "model", 0], checkpoint: "first", problem }] })));
    fireEvent.click(await status("1 warning"));
    const imported = within(await list()).getByRole("group", { name: "import_components.model[0]: warnings" });
    expect(within(imported).getByText(problem)).toBeTruthy();
  }, 15_000);

  test("a checkpoint import a launch gives is no warning: its card and its dialog say so", async () => {
    const at_launch = "its checkpoint is given at launch (ask_at_launch), so what it brings in is known then";
    renderAt(`/sessions/${FILE}`, bridge(() => json({ ...GRAPH, import_previews: [
      { entry: "import_components.model[0]", path: ["import_components", "model", 0], checkpoint: "ask_at_launch", problem: null, at_launch }] })));
    await status("no errors or warnings");
    expect(await screen.findByText("Checkpoint given at launch")).toBeTruthy();
    expect(screen.queryByText("Checkpoint unavailable")).toBeNull();
    fireEvent.click(await canvasNode("import_components.model[0]"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/^Its checkpoint is given at launch/)).toBeTruthy();
    expect(within(dialog).queryByText("Checkpoint unavailable")).toBeNull();
    expect(within(dialog).queryByText("Restored settings come from the checkpoint.")).toBeNull();
  }, 15_000);

  test("an import left to its launch is listed as not checked, with no green tick", async () => {
    const at_launch = "its checkpoint is given at launch (ask_at_launch), so what it brings in is known then";
    renderAt(`/sessions/${FILE}`, bridge(() => json({ ...GRAPH, import_previews: [
      { entry: "import_components.model", path: ["import_components", "model"], checkpoint: "ask_at_launch", problem: null, at_launch }] })));
    await canvasNode("import_components.model");
    const icon = await status("no errors or warnings");
    await waitFor(() => expect(icon.getAttribute("data-level")).toBe("unchecked"));
    fireEvent.click(icon);
    const left = within(await list()).getByRole("group", { name: "import_components.model: not checked" });
    expect(within(left).getByText(/given at launch/)).toBeTruthy();
    expect(screen.queryByText("Checkpoint unavailable")).toBeNull();
  }, 15_000);

  test("an import a launch would refuse is an error, opened to its reason, not an unavailable checkpoint", async () => {
    const problem = "import_components.net: the checkpoint has no component 'net'; it holds ['head']";
    renderAt(`/sessions/${FILE}`, bridge(() => json({ ...GRAPH, import_previews: [
      { entry: "import_components.net", path: ["import_components", "net"], checkpoint: "runs/a", problem, instance: "net#imported", refused: true }] })));
    fireEvent.click(await status("1 error"));
    const refused = within(await list()).getByRole("group", { name: "import_components.net: errors" });
    expect(within(refused).getByText(problem)).toBeTruthy();
    expect(screen.queryByText("Checkpoint unavailable")).toBeNull();
    fireEvent.click(within(refused).getByRole("button", { name: "import_components.net" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(within(dialog).getByLabelText("What needs fixing")).getByText(problem)).toBeTruthy();
    expect(within(dialog).queryByText("Checkpoint unavailable")).toBeNull();
  }, 15_000);

  test("a refused import of several components is said once, on each of their cards", async () => {
    const problem = "import_components.from: the checkpoint has no component 'net'; it holds ['head']";
    renderAt(`/sessions/${FILE}`, bridge(() => json({ ...GRAPH, import_previews: [
      { entry: "import_components.from", path: ["import_components", "from"], checkpoint: "runs/a", problem,
        instances: ["net#imported", "head#imported"], refused: true }] })));
    fireEvent.click(await status("1 error"));
    const refused = within(await list()).getByRole("group", { name: "net#imported, head#imported: errors" });
    expect(within(refused).getByText(problem)).toBeTruthy();
    for (const name of ["net#imported", "head#imported"]) expect(await canvasNode(name)).toBeTruthy();
    expect(screen.getAllByText("Import refused")).toHaveLength(2);
  }, 15_000);

  test("a dependency on what an unreadable checkpoint would bring is a warning, not an error", async () => {
    const message = "net points to 'model#teacher', which is unavailable in this preview.";
    renderAt(`/sessions/${FILE}`, bridge(() => json({ ...GRAPH, nodes: GRAPH.nodes.map((item) =>
      item.name === "optimizer" ? { ...item, unavailable: [message] } : item) })));
    fireEvent.click(await status("1 warning"));
    const optimizer = within(await list()).getByRole("group", { name: "optimizer: warnings" });
    expect(within(optimizer).getByText(message)).toBeTruthy();
    fireEvent.click(within(optimizer).getByRole("button", { name: "optimizer" }));
    expect(within(await screen.findByRole("dialog")).getByLabelText("optimizer.lr")).toBeTruthy();
  }, 15_000);

  test("an edit that cannot be drawn is an error of the edit, with its full text kept", async () => {
    const base = bridge();
    renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/session-edits/execution-graph"
      ? json({ code: "invalid", message: "The session cannot be planned. Step train reads nothing.", problems: [] }, 422)
      : base(url, request));
    await status("no errors or warnings");
    await changeLr();
    fireEvent.click(await status("1 error"));
    const edit = within(await list()).getByRole("group", { name: "this edit: errors" });
    expect(within(edit).getByText("The canvas shows the last drawing it could make: The session cannot be planned")).toBeTruthy();
    expect(within(edit).getByText("The session cannot be planned. Step train reads nothing.")).toBeTruthy();
  }, 15_000);

  test("while an edit is still being checked, the status keeps what it last knew", async () => {
    const base = bridge(faultyGraph);
    const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/configs/resolve"
      ? new Promise<Response>(() => {})
      : url.pathname === "/api/v1/session-edits/execution-graph" ? faultyGraph() : base(url, request));
    await status("1 error");
    await changeLr();
    await waitFor(() => expect(posted(sent, "/api/v1/configs/resolve").length).toBeGreaterThan(0), { timeout: 4000 });
    await tick();
    expect(screen.getByRole("button", { name: "Errors and warnings: 1 error" })).toBeTruthy();
  }, 15_000);

  test("with auto-save on, an edit saves without opening the Changes panel; its button opens it", async () => {
    localStorage.setItem(AUTO_SAVE_KEY, "true");
    let answerSave: (() => void) | undefined;
    const base = bridge();
    const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/session-edits" && request.method === "POST"
      ? new Promise<Response>((resolve) => { answerSave = () => resolve(base(url, request)!); }) : base(url, request));
    await changeLr();
    await waitFor(() => expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1), { timeout: 4000 });
    expect(screen.queryByRole("region", { name: "Changes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Changes · 1" }));
    expect(within(await screen.findByRole("region", { name: "Changes" })).getByText("optimizer.lr")).toBeTruthy();
    answerSave!();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
  }, 15_000);
});

/** The canvas's bridge, its first `failures` saves refused with `code`. */
function refusingSaves(code: string, status: number, failures = 1) {
  const base = bridge();
  return (url: URL, sent: Sent): Response | undefined => {
    if (url.pathname === "/api/v1/session-edits" && sent.method === "POST" && failures-- > 0)
      return json({ code, message: `refused: ${code}`, problems: [] }, status);
    return base(url, sent);
  };
}

/** Change the optimizer's lr for this session alone, in its dialog. */
async function changeLr() {
  fireEvent.click(await canvasNode("optimizer"));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("optimizer.lr"), { target: { value: "1e-3" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
}

describe("auto-save", () => {
  beforeEach(() => localStorage.setItem(AUTO_SAVE_KEY, "true"));

  test("an edit is saved by itself once its plan is back, once, and the header says so", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, bridge());
    await changeLr();

    await waitFor(() => expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1), { timeout: 4000 });
    expect(posted(sent, "/api/v1/session-edits")[0]!.body).toMatchObject({
      session_file: FILE, allow_invalid_sessions: true,
      changes: [{ override: { path: "optimizer.lr", value: { text: "1e-3", tag: "float" } }, scope: "this_session" }],
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
    expect(await screen.findByText("Saved · also changed 2 other sessions", { selector: '[role="status"]' })).toBeTruthy();
    await tick();
    expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1);
  }, 15_000);

  test("a refused save pauses auto-save until Retry", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, refusingSaves("conflict", 409));
    await changeLr();

    const changes = await screen.findByRole("region", { name: "Changes" });
    expect(await within(changes).findByText("Nothing was saved", {}, { timeout: 4000 })).toBeTruthy();
    expect(within(changes).getByText(/Auto-save is paused/)).toBeTruthy();
    expect(screen.getByText("Not saved", { selector: '[role="status"]' })).toBeTruthy();
    await tick();
    expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1);

    fireEvent.click(within(changes).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posted(sent, "/api/v1/session-edits")).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
  }, 15_000);

  test("when the history cannot record, the edit may be saved without history", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, refusingSaves("history_unavailable", 503));
    await changeLr();

    const changes = await screen.findByRole("region", { name: "Changes" });
    fireEvent.click(await within(changes).findByRole("button", { name: "Save without history" }, { timeout: 4000 }));
    await waitFor(() => expect(posted(sent, "/api/v1/session-edits")).toHaveLength(2));
    expect(posted(sent, "/api/v1/session-edits")[1]!.body).toMatchObject({ without_history: true });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
  }, 15_000);

  test("turned off in the header, an edit waits for Save", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, bridge());
    fireEvent.click(await screen.findByRole("switch", { name: "Auto-save" }));
    await changeLr();

    const changes = await screen.findByRole("region", { name: "Changes" });
    await waitFor(() => expect((within(changes).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false));
    await tick();
    expect(posted(sent, "/api/v1/session-edits")).toHaveLength(0);
    expect(localStorage.getItem(AUTO_SAVE_KEY)).toBe("false");
  }, 15_000);
});

/** A recorded version of the session's history, as the bridge answers it. */
const version = (id: string, summary: string, extra: object = {}) => ({
  id, parent: null, time: "2026-12-09T10:00:00Z", origin: "canvas", summary, files: [FILE], about: [FILE],
  undoes: null, redoes: null, restores: null, ...extra,
});

/** The canvas's bridge with a saved change to undo (`undone`: what the undo answers). */
function withSavedChange(undone: () => Response = () => json(version("v2", "undo", { origin: "undo", undoes: "v1" }))) {
  const base = bridge();
  let undoneYet = false;
  return (url: URL, sent: Sent): Response | undefined => {
    if (url.pathname === "/api/v1/config-versions/undo-state") return json(undoneYet
      ? { undo: null, redo: version("v1", "set optimizer.lr"), barrier: null, changed_outside: false }
      : { undo: version("v1", "set optimizer.lr"), redo: null, barrier: null, changed_outside: false });
    if (url.pathname === "/api/v1/config-versions/undo" && sent.method === "POST") {
      const answer = undone();
      if (answer.ok) undoneYet = true;
      return answer;
    }
    return base(url, sent);
  };
}

const undoButton = () => screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
const redoButton = () => screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement;

describe("undo and redo", () => {
  test("a saved change is undone through the history, also after a reload, and the session read again", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, withSavedChange());
    await canvasNode("optimizer");
    await waitFor(() => expect(undoButton().disabled).toBe(false));
    expect(redoButton().disabled).toBe(true);
    const reads = () => sent.filter(({ url, method }) => method === "GET" && url.pathname === `/api/v1/configs/${FILE}`).length;
    const before = reads();

    fireEvent.click(undoButton());

    await waitFor(() => expect(posted(sent, "/api/v1/config-versions/undo")).toHaveLength(1));
    expect(posted(sent, "/api/v1/config-versions/undo")[0]!.body).toEqual({ kind: "session-configs", file: FILE });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await waitFor(() => expect(redoButton().disabled).toBe(false));
    expect(undoButton().disabled).toBe(true);
  }, 15_000);

  test("unsaved edits are undone first, in memory; the saved change after them", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, withSavedChange());
    await changeLr();
    await screen.findByRole("region", { name: "Changes" });

    fireEvent.click(undoButton());
    await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
    expect(posted(sent, "/api/v1/config-versions/undo")).toHaveLength(0);
    expect(redoButton().disabled).toBe(false);          // the edit, redone in memory

    await waitFor(() => expect(undoButton().disabled).toBe(false));
    fireEvent.click(undoButton());
    await waitFor(() => expect(posted(sent, "/api/v1/config-versions/undo")).toHaveLength(1));
  }, 15_000);

  test("an undo refused because a file changed since says why", async () => {
    renderAt(`/sessions/${FILE}`, withSavedChange(() => json({
      code: "conflict", message: "configs/shared.yaml changed since, by canvas: set lr", problems: [] }, 409)));
    await canvasNode("optimizer");
    await waitFor(() => expect(undoButton().disabled).toBe(false));

    fireEvent.click(undoButton());

    const why = await screen.findByLabelText("Why it was not undone");
    expect(within(why).getByText(/changed since, by canvas/)).toBeTruthy();
    fireEvent.click(within(why).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByLabelText("Why it was not undone")).toBeNull());
  }, 15_000);
});

test("a component marked red says in its dialog what needs fixing", async () => {
  const unplaced = "evaluate reads loss, which nothing writes before it";
  const marked = { ...GRAPH, nodes: GRAPH.nodes.map((item) => (item.name === "evaluate" ? { ...item, unplaced } : item)) };
  renderAt(`/sessions/${FILE}`, bridge(() => json(marked)));
  expect((await screen.findAllByText("needs fixing", {}, { timeout: 4000 })).length).toBeGreaterThan(0);
  fireEvent.click(await canvasNode("evaluate"));
  const dialog = await screen.findByRole("dialog");
  expect(within(within(dialog).getByLabelText("What needs fixing")).getByText(unplaced)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  // A component with nothing wrong has no such list.
  fireEvent.click(await canvasNode("train"));
  expect(within(await screen.findByRole("dialog")).queryByLabelText("What needs fixing")).toBeNull();
}, 15_000);

describe("a session_config's schema", () => {
  it("offers how long it runs only while the session gives neither", () => {
    expect(Object.keys(sessionConfigSchema(DESCRIBED, new Set(["components_package"])).properties ?? {})).toEqual(["device", "max_iterations", "epochs"]);
    expect(Object.keys(sessionConfigSchema(DESCRIBED, new Set(["epochs"])).properties ?? {})).toEqual(["device"]);
    expect(sessionConfigSchema(DESCRIBED, new Set()).properties?.device).toEqual({ type: "string", default: "cpu" });
  });
});

const catalogEntry = (name: string, kind: string, origin: string, dependencies: { name: string; kind: string }[] = [], summary = "") => ({
  name, kind, origin, summary, group: kind === "step" ? "steps" : kind === "hook" ? "hooks" : "resources", implementation: `x.${name}`,
  session_types: ["training"], description: null, reads: [], writes: [], activates: [], singleton: false, rank_zero_only: false,
  deprecated: null, config_schema: {}, dependencies: dependencies.map((item) => ({ ...item, local: false, description: null })),
});

/** The bridge for a session edited: a small catalog; an edit's graph and session with what it adds. */
function editingBridge(): (url: URL, request: Sent) => Response | undefined {
  const answer = bridge();
  return (url, request) => {
    if (url.pathname === "/api/v1/catalog/components") return json([
      catalogEntry("train_step", "step", "project", [{ name: "optimizer", kind: "resource" }]),
      catalogEntry("eval_step", "step", "project"),
      catalogEntry("adam", "resource", "project"),
      catalogEntry("timer", "hook", "framework", [], "Times each iteration"),
    ]);
    if (url.pathname === "/api/v1/catalog/roles") return json([{ name: "optimizer", kind: "resource", description: null, deprecated: null }]);
    if (url.pathname === "/api/v1/session-edits/execution-graph") {
      // Planned with what the edit adds, in its place; adam's values still to fill in.
      const adds = (request.body as { overrides: { path: string; value_yaml?: string }[] }).overrides.some((item) => item.path === "adam");
      const resource = GRAPH.nodes.find((node) => node.category === "resource")!;
      return json(adds ? { ...GRAPH, problems: ["role_bindings.dataset: 'nope' is not a registered component"],
        nodes: [...GRAPH.nodes, { ...resource, name: "adam", id: "Resource.adam", component: "adam",
          config_problem: "Invalid adam config: missing required keys ['lr']" }] } : GRAPH);
    }
    if (url.pathname === "/api/v1/configs/resolve") {
      // The session the edit makes: with the components it adds.
      const added = (request.body as { overrides: { path: string; value_yaml?: string }[] }).overrides
        .filter((override) => override.value_yaml === "{}").map((override) => ({ instance: override.path, component: override.path, path: [override.path] }));
      return json({ ...VIEW, components: [...COMPONENTS, ...added], conflict: false });
    }
    return answer(url, request);
  };
}

test("components are inserted, wired by their pins and removed; a role shows what fills it", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, editingBridge());
  await canvasNode("train");
  // The role the steps need is the component of its name; the canvas is editable as it opens.
  expect(await screen.findByText(/role · optimizer/)).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Insert" }));
  const picker = await screen.findByRole("dialog", { name: "Insert" });
  // A new component, a tab per category, a card per component.
  expect(within(picker).getByRole("tab", { name: "Hooks" })).toBeTruthy();
  expect(within(picker).getByRole("button", { name: "train_step" })).toBeTruthy();
  fireEvent.click(within(picker).getByRole("tab", { name: "Resources" }));
  fireEvent.click(within(picker).getByRole("button", { name: "adam" }));
  fireEvent.click(within(picker).getByRole("button", { name: "Insert" }));
  // Drawn in its place, red while its values are still to fill in.
  expect((await screen.findAllByText("needs fixing", {}, { timeout: 4000 })).length).toBe(2);
  expect(await canvasNode("adam")).toBeTruthy();
  expect(screen.queryByText("not placed")).toBeNull();
  // Launching waits: it opens the list of what to fix first.
  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  const fix = await screen.findByRole("region", { name: "Errors and warnings" });
  expect(within(fix).getByRole("button", { name: "adam" })).toBeTruthy();
  // What is no one component's is the session settings'.
  expect(within(fix).getByRole("button", { name: "session settings" })).toBeTruthy();
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits/execution-graph").length).toBeGreaterThan(0));
  expect((posted(sent, "/api/v1/session-edits/execution-graph").at(-1)?.body as { overrides: unknown[] }).overrides).toContainEqual(
    { path: "adam", value_yaml: "{}" });

  // A pin clicked: what fills it, and a component of its category wired here only.
  fireEvent.click(await screen.findByLabelText("Pin train.optimizer"));
  const pin = await screen.findByRole("dialog", { name: "train needs optimizer" });
  expect(within(pin).getByText(/filled by the role optimizer/)).toBeTruthy();
  const row = within(pin).getAllByRole("row").find((item) => item.textContent?.startsWith("optimizer"))!;
  fireEvent.click(within(row).getByRole("button", { name: "This component only" }));
  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(await within(changes).findByText("train.dependency_bindings.optimizer")).toBeTruthy();

  fireEvent.click(await canvasNode("evaluate"));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove from the session" }));
  expect(await within(changes).findByText("evaluate")).toBeTruthy();
}, 20_000);

test("a dependency inserted from a pin is drawn above what it was added for, inside its panel", async () => {
  localStorage.clear();
  // The panel of the session's own components made larger (as if dragged by its edge).
  localStorage.setItem(`naavik.canvas.v1:${FILE}`, JSON.stringify({ "panel-own": { x: 0, y: 126, width: 600, height: 300 } }));
  renderAt(`/sessions/${FILE}`, editingBridge());
  await canvasNode("train");
  fireEvent.click(await screen.findByLabelText("Pin train.optimizer"));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "train needs optimizer" }))
    .getByRole("button", { name: /Insert a new resource/ }));
  const picker = await screen.findByRole("dialog", { name: "Insert a resource" });
  // Opened from a pin: only what fits it.
  expect(within(picker).queryByRole("tab", { name: "Steps" })).toBeNull();
  fireEvent.click(within(picker).getByRole("button", { name: "adam" }));
  fireEvent.click(within(picker).getByRole("button", { name: "Insert" }));
  const at = (name: string) => {
    const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${name}"]`)!;
    const [, x, y] = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(node.style.transform)!;
    return { x: Number(x), y: Number(y) };
  };
  // Never out of its panel; made larger, the panel lets it be straight above what it was added for.
  await waitFor(() => {
    const adam = at("adam");
    expect(adam.x).toBeCloseTo(at("train").x);
    expect(adam.x + 170).toBeLessThanOrEqual(600);
    expect(adam.y).toBeGreaterThanOrEqual(126);
  }, { timeout: 4000 });
}, 20_000);

test("a shared component file of the campaign or the repository is inserted: the session includes it", async () => {
  const answer = editingBridge();
  const repositoryFile = "shared-components/timer.yaml";
  const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => {
    if (url.pathname === "/api/v1/campaigns")
      return json([{ name: "vit", sessions: [FILE], missions: [], shared_components: ["campaigns/vit/shared-components/optim.yaml"] }]);
    if (url.pathname === "/api/v1/outside-campaigns") return json({ shared_components: [repositoryFile], in_no_campaign: [] });
    if (url.pathname === `/api/v1/configs/${repositoryFile}`)
      return json({ ...VIEW, path: repositoryFile, components: [{ instance: "timer", component: "timer", path: ["timer"] }] });
    return answer(url, request);
  });
  await canvasNode("train");
  fireEvent.click(await screen.findByRole("button", { name: "Insert" }));
  const picker = await screen.findByRole("dialog", { name: "Insert" });
  expect(within(picker).getByText("In campaign vit")).toBeTruthy();
  fireEvent.click(within(picker).getByText("Global components"));
  fireEvent.click(await within(picker).findByRole("button", { name: repositoryFile }));
  fireEvent.click(within(picker).getByRole("button", { name: "Insert" }));
  // Drawn as the session including it (resolved with it), saved as an include.
  await waitFor(() => expect((posted(sent, "/api/v1/configs/resolve").at(-1)?.body as { includes: string[] }).includes)
    .toEqual([repositoryFile]));
  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText(repositoryFile)).toBeTruthy();
  await waitFor(() => expect((posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: unknown[] }).changes)
    .toContainEqual({ kind: "include_shared", file: repositoryFile }));
}, 20_000);

test("only the components ticked of a shared file are taken: the session includes those", async () => {
  const answer = editingBridge();
  const repositoryFile = "shared-components/hooks.yaml";
  const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => {
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === "/api/v1/outside-campaigns") return json({ shared_components: [repositoryFile], in_no_campaign: [] });
    if (url.pathname === `/api/v1/configs/${repositoryFile}`)
      return json({ ...VIEW, path: repositoryFile, components: [
        { instance: "timer", component: "timer", path: ["timer"] },
        { instance: "data_recorder", component: "data_recorder", path: ["data_recorder"] }] });
    return answer(url, request);
  });
  await canvasNode("train");
  fireEvent.click(await screen.findByRole("button", { name: "Insert" }));
  const picker = await screen.findByRole("dialog", { name: "Insert" });
  fireEvent.click(within(picker).getByText("Global components"));
  fireEvent.click(await within(picker).findByRole("button", { name: repositoryFile }));
  // All ticked at first (the whole file); none ticked, nothing to insert.
  const take = await within(picker).findByRole("checkbox", { name: "data_recorder" });
  expect((take as HTMLInputElement).checked).toBe(true);
  fireEvent.click(take);
  fireEvent.click(within(picker).getByRole("checkbox", { name: "timer" }));
  expect((within(picker).getByRole("button", { name: "Insert" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(picker).getByRole("checkbox", { name: "timer" }));
  fireEvent.click(within(picker).getByRole("button", { name: "Insert" }));

  const taking = { file: repositoryFile, components: ["timer"] };
  await waitFor(() => expect((posted(sent, "/api/v1/configs/resolve").at(-1)?.body as { includes: unknown[] }).includes)
    .toEqual([taking]));
  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText(/only timer/)).toBeTruthy();
  await waitFor(() => expect((posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: unknown[] }).changes)
    .toContainEqual({ kind: "include_shared", ...taking }));
}, 20_000);

test("a component taken from a shared file is copied to the session", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, bridge());
  fireEvent.click(await canvasNode("optimizer"));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy to this session" }));
  expect(within(dialog).getByText(/copied to this session when saved/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));

  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText(/copied to this session/)).toBeTruthy();
  await waitFor(() => expect((posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: unknown[] }).changes)
    .toEqual([{ kind: "stop_taking_component", entry: "optimizer" }]));
}, 20_000);

test("a component listed under its group (resources, steps) is moved by its name, wherever its entry is written", async () => {
  const grouped = { ...VIEW,
    session: mapping([
      ["session_config", mapping([["components_package", scalar("project.components", "str")]])],
      ["resources", mapping([["optimizer", mapping([["lr", scalar("3e-4", "float", SHARED)]])]])],
      ["steps", mapping([["train", mapping([["clip", scalar("1.0", "float")]])], ["evaluate", mapping([])]])],
    ]),
    components: COMPONENTS.map((item) => ({ ...item, path: [item.instance === "optimizer" ? "resources" : "steps", item.instance] })) };
  const answer = bridge();
  const { sent } = renderAt(`/sessions/${FILE}`, (url, asked) => {
    if (url.pathname === `/api/v1/configs/${FILE}`) return json(grouped);
    if (url.pathname === "/api/v1/configs/resolve") return json({ ...grouped, conflict: false });
    return answer(url, asked);
  });
  const planned = () => (posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: unknown[] } | undefined)?.changes;
  for (const [component, button, move] of [
    ["optimizer", "Copy to this session", { kind: "stop_taking_component", entry: "optimizer" }],
    ["train", "Share in campaign", { kind: "share_component", entry: "train", level: "campaign" }],
    ["train", "Share globally", { kind: "share_component", entry: "train", level: "repository" }],
  ] as const) {
    fireEvent.click(await canvasNode(component));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: button }));
    await waitFor(() => expect(planned()).toEqual([move]));
    // Undone where it was made: the dialog knows the move for its own.
    fireEvent.click(within(dialog).getByRole("button", { name: "undo" }));
    expect(within(dialog).getByRole("button", { name: button })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
}, 20_000);

describe("what is wrong with an edit's components", () => {
  it("says what else the session would refuse a component for", () => {
    const both = "iteration_context key 'mask' is written by both";
    const found = componentProblems([], [{ name: "load", refused: [both] }, { name: "union", refused: [both] }, { name: "loss", refused: [] }], []);
    expect(Object.fromEntries(found)).toEqual({ load: [both], union: [both] });
  });

  it("draws a key two steps write, a line from each, and a cycle", () => {
    const step = (name: string) => ({ ...node(name, "step"), refused: ["refused"] });
    const read = (reader: string, writer: string, key: string) => ({ source: reader, target: writer, kind: "reads", asked: key });
    const names = ["load", "union", "loss"];
    const graph = { ...GRAPH, setup: [], pre_iteration: [], post_iteration: [], nodes: names.map(step),
      steps: names.map((name) => ({ node: name, method: "run" })),
      edges: [read("loss", "load", "mask"), read("loss", "union", "mask"), read("load", "loss", "scale")] } as unknown as ExecutionGraph;
    const drawn = canvasLayout({ graph, base: SESSION, sessionFile: FILE, components: [], files: FILES, changed: [] });
    expect(drawn.nodes.map((item) => item.id)).toEqual(expect.arrayContaining(names));
    expect(drawn.edges.filter((edge) => edge.kind === "reads").map((edge) => [edge.source, edge.target]).sort())
      .toEqual([["load", "loss"], ["union", "loss"]]);
  });

  it("gathers what each one's node says and the edit's problems inside its entry", () => {
    const components = [{ instance: "adam", component: "adam", path: ["adam"] }, { instance: "timer", component: "timer", path: ["hooks", "timer"] }];
    const found = componentProblems(components, [
      { name: "adam", config_problem: "missing lr", unfilled: ["nothing fills model"] },
      { name: "timer", config_problem: null, unplaced: "nothing orders it" },
    ], [
      { message: "overrides[1]: '' reads as null, not int", kind: "invalid_value", location: { path: ["hooks", "timer", "call_every"] } as never },
      { message: "elsewhere", kind: "invalid_value", location: { path: ["session_config", "rng_seed"] } as never },
    ]);
    expect(Object.fromEntries(found)).toEqual({
      adam: ["missing lr", "nothing fills model"],
      timer: ["nothing orders it", "overrides[1]: '' reads as null, not int"],
    });
  });
});

test("a role nothing fills opens: what it is, what needs it; a new component inserted from there fills it", async () => {
  const editing = editingBridge();
  const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => {
    if (url.pathname === "/api/v1/catalog/components") return json([
      catalogEntry("train_step", "step", "project", [{ name: "optimizer", kind: "resource" }, { name: "lr_schedule", kind: "resource" }]),
      catalogEntry("adam", "resource", "project"),
    ]);
    if (url.pathname === "/api/v1/catalog/roles") return json([
      { name: "optimizer", kind: "resource", description: null, deprecated: null },
      { name: "lr_schedule", kind: "resource", description: "How the step size changes", deprecated: null },
    ]);
    return editing(url, request);
  });
  await canvasNode("train");
  fireEvent.click(await screen.findByRole("button", { name: "Open role lr_schedule" }));
  const dialog = await screen.findByRole("dialog", { name: "Role lr_schedule" });
  expect(within(dialog).getByText("How the step size changes")).toBeTruthy();
  expect(within(dialog).getByText(/Needed by: train/)).toBeTruthy();
  expect(within(dialog).getByText(/nothing fills it/)).toBeTruthy();
  // A new one inserted fills it.
  fireEvent.click(within(dialog).getByRole("button", { name: /Insert a new resource/ }));
  const picker = await screen.findByRole("dialog", { name: "Insert a resource" });
  fireEvent.click(within(picker).getByRole("button", { name: "adam" }));
  fireEvent.click(within(picker).getByRole("button", { name: "Insert" }));
  await waitFor(() => expect(JSON.stringify(posted(sent, "/api/v1/session-edits/plan").at(-1)?.body ?? {})).toMatch(/lr_schedule.*adam|adam.*lr_schedule/));
}, 15_000);

test("a role nothing fills is filled by a component of the session from its dialog", async () => {
  const editing = editingBridge();
  const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => {
    if (url.pathname === "/api/v1/catalog/components") return json([
      catalogEntry("train_step", "step", "project", [{ name: "optimizer", kind: "resource" }, { name: "lr_schedule", kind: "resource" }]),
      catalogEntry("adam", "resource", "project"),
    ]);
    if (url.pathname === "/api/v1/catalog/roles") return json([
      { name: "optimizer", kind: "resource", description: null, deprecated: null },
      { name: "lr_schedule", kind: "resource", description: null, deprecated: null },
    ]);
    return editing(url, request);
  });
  await canvasNode("train");
  fireEvent.click(await screen.findByRole("button", { name: "Open role lr_schedule" }));
  const dialog = await screen.findByRole("dialog", { name: "Role lr_schedule" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Fill lr_schedule with optimizer" }));
  await waitFor(() => expect(JSON.stringify(posted(sent, "/api/v1/session-edits/plan").at(-1)?.body ?? {})).toMatch(/role_bindings.*lr_schedule|lr_schedule.*role_bindings/));
  expect(JSON.stringify(posted(sent, "/api/v1/session-edits/plan").at(-1)!.body)).toContain("optimizer");
}, 15_000);

test("a role's card opens what may fill it, each by its whole name and what it does; it is filled, or unbound, there", async () => {
  const editing = editingBridge();
  const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => {
    if (url.pathname === "/api/v1/catalog/components") return json([
      catalogEntry("train_step", "step", "project", [{ name: "optimizer", kind: "resource" }, { name: "lr_schedule", kind: "resource" }]),
      { ...catalogEntry("adam", "resource", "project"), summary: "Adam, with decoupled decay" },
    ]);
    if (url.pathname === "/api/v1/catalog/roles") return json([{ name: "lr_schedule", kind: "resource", description: null, deprecated: null }]);
    if (url.pathname === "/api/v1/configs/resolve") {
      // The session the edit makes: with the role bound, once it is.
      const filler = (request.body as { overrides: { path: string; value?: { text: string } }[] }).overrides
        .find((item) => item.path === "role_bindings.lr_schedule")?.value?.text;
      return json({ ...VIEW, conflict: false, session: filler === undefined ? SESSION : { ...(SESSION as object), entries: [
        ...(SESSION as { entries: unknown[] }).entries, ...(mapping([["role_bindings", mapping([["lr_schedule", scalar(filler, "str")]])]]) as unknown as { entries: unknown[] }).entries] } });
    }
    return editing(url, request);
  });
  const bound = () => lastPlan().filter((item) => item.path === "role_bindings.lr_schedule").map((item) => item.value?.text);
  const lastPlan = () => (posted(sent, "/api/v1/session-edits/execution-graph").at(-1)?.body as { overrides: { path: string; value?: { text: string } }[] } | undefined)?.overrides ?? [];
  await canvasNode("train");
  fireEvent.click(await screen.findByRole("button", { name: "Fill the role lr_schedule" }));
  const dialog = await screen.findByRole("dialog", { name: "Role lr_schedule" });
  const card = within(dialog).getByRole("button", { name: "Fill lr_schedule with optimizer" });
  expect(card.textContent).toContain("Adam, with decoupled decay");
  expect(within(dialog).queryByRole("button", { name: "Unbind" })).toBeNull();                  // nothing bound yet
  fireEvent.click(card);
  await waitFor(() => expect(bound()).toEqual(["optimizer"]), { timeout: 4000 });

  fireEvent.click(await screen.findByRole("button", { name: "Fill the role lr_schedule" }));
  const again = await screen.findByRole("dialog", { name: "Role lr_schedule" });
  await waitFor(() => expect(within(again).getByRole("button", { name: "Fill lr_schedule with optimizer" }).getAttribute("aria-pressed")).toBe("true"), { timeout: 4000 });
  fireEvent.click(within(again).getByRole("button", { name: "Unbind" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Role lr_schedule" })).toBeNull());
  await waitFor(() => expect(screen.getByRole("button", { name: "Fill the role lr_schedule" }).textContent).toBe("choose what fills it"), { timeout: 4000 });
}, 15_000);

describe("importing a component from another run's checkpoint", () => {
  type Sentable = { path: string; value_yaml?: string; value?: { text: string }; remove?: boolean };
  /** The bridge of a session whose `train` needs an `encoder`; its graph previews the import the edit adds. */
  function importBridge() {
    const editing = editingBridge();
    const asked: URL[] = [];
    const answer = (url: URL, request: Sent) => {
      if (url.pathname === "/api/v1/catalog/components") return json([
        catalogEntry("train_step", "step", "project", [{ name: "optimizer", kind: "resource" }, { name: "encoder", kind: "resource", local: true }] as never),
        catalogEntry("eval_step", "step", "project"),
        { ...catalogEntry("adam", "resource", "project") },
        { ...catalogEntry("vit_encoder", "stateful_resource", "project"), summary: "A small vision transformer" },
        { ...catalogEntry("run_state", "resource", "project"), singleton: true },
      ]);
      if (url.pathname === "/api/v1/session-imports/components") {
        asked.push(url);
        return json(url.searchParams.get("checkpoint") === "ask_at_launch"
          ? { components: [], problem: null, at_launch: "its checkpoint is given at launch" }
          : url.searchParams.get("checkpoint") === "runs/a"
            ? { components: [{ name: "vit_encoder", brings: ["patches", "blocks"], problem: null }, { name: "patches", brings: [], problem: null }], problem: null, at_launch: null }
            : { components: [], problem: "import_components.checkpoint does not exist: runs/gone", at_launch: null });
      }
      const overrides = (request.body as { overrides?: Sentable[] } | undefined)?.overrides ?? [];
      const added = overrides.find((item) => item.path === "import_components.from")?.value_yaml;
      const names = added ? (JSON.parse(added) as { component_names: string[] }).component_names : [];
      const wired = overrides.find((item) => item.path === "train.dependency_bindings.encoder")?.value?.text;
      if (url.pathname === "/api/v1/session-edits/execution-graph") return json({ ...GRAPH, import_previews: added ? [
        { entry: "import_components.from", path: ["import_components", "from"], checkpoint: "ask_at_launch", problem: null,
          at_launch: "its checkpoint is given at launch", instances: names.map((name) => `${name}#imported`) }] : [] });
      if (url.pathname === "/api/v1/configs/resolve") {
        const entries = (SESSION as unknown as { entries: { key: string; node: unknown }[] }).entries;
        const more = (mapping([
          ...(added ? [["import_components", mapping([["from", nodeOf(JSON.parse(added))]] as never)] as [string, unknown]] : []),
        ] as never) as unknown as { entries: typeof entries }).entries;
        const train = mapping([["clip", scalar("1.0", "float")],
          ...(wired ? [["dependency_bindings", mapping([["encoder", scalar(wired, "str")]])] as [string, unknown]] : [])] as never);
        return json({ ...VIEW, conflict: false, session: { ...(SESSION as object),
          entries: [...entries.map((item) => (item.key === "train" ? { ...item, node: train } : item)), ...more] } });
      }
      return editing(url, request);
    };
    return { answer, asked };
  }
  const lastEdit = (sent: (Sent & { url: URL })[]) =>
    (posted(sent, "/api/v1/session-edits/execution-graph").at(-1)?.body as { overrides: Sentable[] } | undefined)?.overrides ?? [];
  const openImport = async () => {
    await canvasNode("train");
    fireEvent.click(await screen.findByRole("button", { name: "Insert" }));
    const picker = await screen.findByRole("dialog", { name: "Insert" });
    fireEvent.click(within(picker).getByText("From a checkpoint"));
    return picker;
  };

  test("a checkpoint shows what it holds; the component chosen is imported by its name", async () => {
    const { answer } = importBridge();
    const { sent } = renderAt(`/sessions/${FILE}`, answer);
    const picker = await openImport();
    const insert = within(picker).getByRole("button", { name: "Insert" }) as HTMLButtonElement;
    expect(within(picker).getByText("Choose a checkpoint to see what it holds.")).toBeTruthy();
    fireEvent.change(within(picker).getByLabelText("Checkpoint"), { target: { value: "runs/gone" } });
    expect(await within(picker).findByText(/does not exist: runs\/gone/, {}, { timeout: 4000 })).toBeTruthy();
    fireEvent.change(within(picker).getByLabelText("Checkpoint"), { target: { value: "runs/a" } });
    const card = await within(picker).findByRole("button", { name: "vit_encoder" }, { timeout: 4000 });
    expect(card.textContent).toMatch(/brings 2 more/);
    expect(insert.disabled).toBe(true);
    fireEvent.click(card);
    expect(within(picker).getByLabelText("Instance name").textContent).toContain("vit_encoder#imported");
    fireEvent.change(within(picker).getByLabelText("Instance suffix"), { target: { value: "teacher" } });
    expect(within(picker).getByLabelText("Instance name").textContent).toContain("vit_encoder#teacher");
    fireEvent.click(insert);
    await waitFor(() => expect(lastEdit(sent)).toHaveLength(1), { timeout: 4000 });
    const [added] = lastEdit(sent);
    expect(added!.path).toBe("import_components.from");
    expect(JSON.parse(added!.value_yaml!)).toEqual({ checkpoint: "runs/a", component_names: ["vit_encoder"], instance_name: "teacher" });
  }, 20_000);

  test("several components of a checkpoint are imported together, each drawn, and one is taken out alone", async () => {
    const { answer } = importBridge();
    const { sent } = renderAt(`/sessions/${FILE}`, answer);
    const picker = await openImport();
    fireEvent.click(within(picker).getByRole("button", { name: "ask the checkpoint at launch" }));
    const card = async (name: string) => within(picker).findByRole("button", { name }, { timeout: 4000 });
    for (const name of ["vit_encoder", "adam"]) fireEvent.click(await card(name));
    expect((await card("vit_encoder")).getAttribute("aria-pressed")).toBe("true");
    expect(within(picker).getByLabelText("Instance name").textContent).toContain("vit_encoder#imported, adam#imported");
    fireEvent.click(await card("adam"));
    expect(within(picker).getByLabelText("Instance name").textContent).not.toContain("adam");
    fireEvent.click(await card("adam"));
    fireEvent.click(within(picker).getByRole("button", { name: "Insert" }));
    await waitFor(() => expect(JSON.parse(lastEdit(sent)[0]!.value_yaml!)).toEqual(
      { checkpoint: "ask_at_launch", component_names: ["vit_encoder", "adam"] }), { timeout: 4000 });

    expect(await canvasNode("vit_encoder#imported")).toBeTruthy();
    fireEvent.click(await canvasNode("adam#imported"));
    const dialog = await screen.findByRole("dialog", { name: "adam#imported" });
    expect(within(dialog).getByLabelText("Imported together").textContent).toContain("with vit_encoder#imported");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove this component" }));
    await waitFor(() => expect(JSON.parse(lastEdit(sent)[0]!.value_yaml!).component_names).toEqual(["vit_encoder"]), { timeout: 4000 });
    await waitFor(() => expect(screen.queryByLabelText("Open adam#imported", { selector: "button" })).toBeNull(), { timeout: 4000 });
    expect(await canvasNode("vit_encoder#imported")).toBeTruthy();
  }, 25_000);

  test("asked at launch: one of the project's resources is chosen, connected like any other, and taken out with its wire", async () => {
    const { answer } = importBridge();
    const { sent } = renderAt(`/sessions/${FILE}`, answer);
    const picker = await openImport();
    fireEvent.click(within(picker).getByRole("button", { name: "ask the checkpoint at launch" }));
    fireEvent.click(await within(picker).findByRole("button", { name: "vit_encoder" }, { timeout: 4000 }));
    expect(within(picker).queryByRole("button", { name: "run_state" })).toBeNull();               // a run's alone: never imported
    fireEvent.click(within(picker).getByRole("button", { name: "Insert" }));

    // Its card has the output a wire is dragged from, and a pin offers it.
    expect(await canvasNode("vit_encoder#imported")).toBeTruthy();
    expect(await screen.findByLabelText("Output vit_encoder#imported")).toBeTruthy();
    fireEvent.click(await screen.findByLabelText("Pin train.encoder"));
    const pin = await screen.findByRole("dialog", { name: /train needs encoder|encoder/ });
    const row = within(pin).getAllByRole("row").find((item) => item.textContent?.includes("vit_encoder#imported"))!;
    fireEvent.click(within(row).getByRole("button", { name: "This component only" }));
    await waitFor(() => expect(lastEdit(sent)).toContainEqual({ path: "train.dependency_bindings.encoder", value: { text: "vit_encoder#imported", tag: "str" } }), { timeout: 4000 });
    expect(await screen.findByLabelText("Output vit_encoder#imported to train.encoder", {}, { timeout: 4000 })).toBeTruthy();

    fireEvent.click(await canvasNode("vit_encoder#imported"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove the import" }));
    await waitFor(() => expect(screen.queryByLabelText("Open vit_encoder#imported", { selector: "button" })).toBeNull(), { timeout: 4000 });
  }, 25_000);

  /** The saved session importing each of `imports` at launch, `train` wired to `patches#imported`, which they may bring. */
  const awaiting = (...imports: string[]) => {
    const { answer } = importBridge();
    const entries = (SESSION as unknown as { entries: { key: string; node: unknown }[] }).entries;
    const more = (mapping([["import_components", mapping(imports.map((name) =>
      [name, mapping([["checkpoint", scalar("ask_at_launch", "str")]])]) as never)]] as never) as unknown as { entries: typeof entries }).entries;
    const train = mapping([["clip", scalar("1.0", "float")], ["dependency_bindings", mapping([["encoder", scalar("patches#imported", "str")]])]] as never);
    const session = { ...(SESSION as object), entries: [...entries.map((item) => (item.key === "train" ? { ...item, node: train } : item)), ...more] };
    const graph = { ...GRAPH,
      nodes: GRAPH.nodes.map((node) => (node.name === "train" ? { ...node, awaited: [
        { asked: "encoder", target: "patches#imported", imports: imports.map((name) => `import_components.${name}`) }] } : node)),
      import_previews: imports.map((name) => ({ entry: `import_components.${name}`, path: ["import_components", name], checkpoint: "ask_at_launch",
        problem: null, at_launch: "its checkpoint is given at launch", instance: `${name}#imported` })) };
    return renderAt(`/sessions/${FILE}`, (url, request) =>
      url.pathname === `/api/v1/configs/${FILE}` ? json({ ...VIEW, session })
        : url.pathname.endsWith("/execution-graph") && url.pathname !== "/api/v1/session-edits/execution-graph" ? json(graph)
          : answer(url, request));
  };
  const notChecked = async () => {
    fireEvent.click(await screen.findByRole("button", { name: /^Errors and warnings/ }));
    return within(await screen.findByRole("region", { name: "Errors and warnings" })).findByRole("group", { name: "train: not checked" });
  };

  test("a part of the only import a launch gives is wired to its card, said to be unchecked, and taken out with it", async () => {
    const { sent } = awaiting("vit_encoder");
    expect(await screen.findByLabelText("Output vit_encoder#imported to train.encoder", {}, { timeout: 4000 })).toBeTruthy();
    expect((await screen.findByLabelText("Pin train.encoder")).className).not.toContain("canvas-pin-connected");
    expect((await notChecked()).textContent).toContain("encoder uses patches#imported, expected from import_components.vit_encoder");

    fireEvent.click(await canvasNode("import_components.vit_encoder"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove the import" }));
    await waitFor(() => expect(lastEdit(sent).filter((item) => item.remove).map((item) => item.path).sort()).toEqual(
      ["import_components.vit_encoder", "train.dependency_bindings.encoder"]), { timeout: 4000 });
  }, 20_000);

  test("a part either of two imports may bring has no wire, is said to be unchecked, and stays when one is taken out", async () => {
    const { sent } = awaiting("vit_encoder", "adam");
    expect((await notChecked()).textContent).toContain("expected from import_components.vit_encoder or import_components.adam");
    expect(screen.queryByLabelText(/^Output .* to train\.encoder$/)).toBeNull();
    expect((await screen.findByLabelText("Pin train.encoder")).className).not.toContain("canvas-pin-connected");

    fireEvent.click(await canvasNode("import_components.vit_encoder"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove the import" }));
    await waitFor(() => expect(lastEdit(sent).filter((item) => item.remove).map((item) => item.path)).toEqual(["import_components.vit_encoder"]), { timeout: 4000 });
  }, 20_000);

  test("an import under a label has no output, and offers to be named by its component", async () => {
    const { answer } = importBridge();
    const { sent } = renderAt(`/sessions/${FILE}`, (url, request) => {
      if (url.pathname === `/api/v1/configs/${FILE}`) return json({ ...VIEW, session: { ...(SESSION as object), entries: [
        ...(SESSION as unknown as { entries: unknown[] }).entries,
        ...(mapping([["import_components", mapping([["pretrained", mapping([["checkpoint", scalar("ask_at_launch", "str")]])]])]] as never) as unknown as { entries: unknown[] }).entries] } });
      if (url.pathname.endsWith("/execution-graph") && request.method === "GET") return json({ ...GRAPH, import_previews: [
        { entry: "import_components.pretrained", path: ["import_components", "pretrained"], checkpoint: "ask_at_launch", problem: null,
          at_launch: "its checkpoint is given at launch", instance: null }] });
      return answer(url, request);
    });
    fireEvent.click(await canvasNode("import_components.pretrained"));
    expect(screen.queryByLabelText(/^Output import:/)).toBeNull();
    const label = await screen.findByLabelText("A labelled import");
    fireEvent.click(within(label).getByLabelText("Component to import", { selector: "input" }));
    fireEvent.click(await screen.findByRole("option", { name: "vit_encoder", hidden: true }, { timeout: 4000 }));
    fireEvent.click(within(label).getByRole("button", { name: "Import it by this name" }));
    await waitFor(() => expect(lastEdit(sent)).toEqual([
      { path: "import_components.pretrained", remove: true },
      { path: "import_components.from", value_yaml: JSON.stringify({ checkpoint: "ask_at_launch", component_names: ["vit_encoder"] }) }]), { timeout: 4000 });
  }, 20_000);
});

describe("a key line's label", () => {
  it("names a few keys, and how many more a click lists", () => {
    expect(keysSummary(["loss", "lr"])).toBe("loss, lr");
    expect(keysSummary(["a", "b", "c", "d", "e"])).toBe("a, b, c +2 more (click)");
  });
});

test("a component's dialog says which files configure it and which file implements it", async () => {
  const answer = bridge();
  renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/catalog/components"
    ? json([{ ...catalogEntry("adam", "resource", "project"), source_file: "/work/repo/project/optim.py" },
      { ...catalogEntry("train_step", "step", "project"), source_file: null }])
    : answer(url, request));
  // Shared: read from the shared file, its code inside the repository shown relative to it.
  fireEvent.click(await canvasNode("optimizer"));
  let dialog = await screen.findByRole("dialog");
  expect(within(within(dialog).getByLabelText("Configured in")).getByText(`${SHARED} · optimizer`)).toBeTruthy();
  const implemented = within(dialog).getByLabelText("Implemented in");
  expect(await within(implemented).findByText("project/optim.py")).toBeTruthy();
  expect(within(implemented).getByRole("button", { name: "Copy the source file's path" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  // Its own: the session's file; a class Python cannot place says so, with its dotted name.
  fireEvent.click(await canvasNode("train"));
  dialog = await screen.findByRole("dialog");
  expect(within(within(dialog).getByLabelText("Configured in")).getByText(`${FILE} · train`)).toBeTruthy();
  const unplaced = within(dialog).getByLabelText("Implemented in");
  expect(within(unplaced).getByText(/No source file/)).toBeTruthy();
  expect(within(unplaced).getByText("x.train_step")).toBeTruthy();
}, 15_000);

test("a component inserted from a pin is named in the picker, and the pin is wired to that name", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, editingBridge());
  await canvasNode("train");
  fireEvent.click(await screen.findByLabelText("Pin train.optimizer"));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "train needs optimizer" }))
    .getByRole("button", { name: /Insert a new resource/ }));
  const picker = await screen.findByRole("dialog", { name: "Insert a resource" });
  fireEvent.click(within(picker).getByRole("button", { name: "adam" }));
  const suffix = within(picker).getByLabelText("Instance suffix");
  fireEvent.change(suffix, { target: { value: "imported_fast" } });
  expect((within(picker).getByRole("button", { name: "Insert" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(suffix, { target: { value: "fast" } });
  expect(within(picker).getByLabelText("Instance name").textContent).toBe("Added as adam#fast");
  fireEvent.click(within(picker).getByRole("button", { name: "Insert" }));
  await waitFor(() => {
    const overrides = (posted(sent, "/api/v1/session-edits/execution-graph").at(-1)?.body as { overrides: { path: string }[] }).overrides;
    expect(overrides).toContainEqual({ path: "adam#fast", value_yaml: "{}" });
    expect(JSON.stringify(overrides.filter((item) => item.path.startsWith("train.dependency_bindings")))).toContain("adam#fast");
  }, { timeout: 4000 });
}, 20_000);

test("a panel is drawn round what is in it, which stays where it was put", async () => {
  localStorage.clear();
  const position = (id: string) => {
    const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
    const [, x, y] = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(node.style.transform)!;
    return { x: Number(x), y: Number(y), width: parseFloat(node.style.width), height: parseFloat(node.style.height) };
  };
  renderAt(`/sessions/${FILE}`, bridge());
  await canvasNode("optimizer");
  const filePanel = `panel-shared:${SHARED}`;
  const [panel, source, member] = [position("panel-shared"), position(filePanel), position("optimizer")];
  expect(screen.queryByLabelText("Resize Shared")).toBeNull();
  cleanup();
  // Its only member moved right and down within it (as a drag keeps it): the panel follows, the same size.
  localStorage.setItem(`naavik.canvas.v1:${FILE}`, JSON.stringify({
    optimizer: { parent: filePanel, x: member.x - source.x + 40, y: member.y - source.y + 30 },
  }));
  renderAt(`/sessions/${FILE}`, bridge());
  await canvasNode("optimizer");
  await waitFor(() => expect(position("optimizer")).toMatchObject({ x: member.x + 40, y: member.y + 30 }));
  expect(position("panel-shared")).toMatchObject({ x: panel.x + 40, y: panel.y + 30, width: panel.width, height: panel.height });
}, 20_000);

test("a file's panel inside the shared panel is moved like a card: what is in it goes with it", async () => {
  localStorage.clear();
  const filePanel = `panel-shared:${SHARED}`;
  const node = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  const position = (id: string) => {
    const [, x, y] = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(node(id).style.transform)!;
    return { x: Number(x), y: Number(y) };
  };
  renderAt(`/sessions/${FILE}`, bridge());
  await canvasNode("optimizer");
  expect(node(filePanel).className).toContain("draggable");
  const [shared, source, member] = [position("panel-shared"), position(filePanel), position("optimizer")];
  cleanup();
  // Moved right and down within the shared panel (as a drag keeps it).
  localStorage.setItem(`naavik.canvas.v1:${FILE}`, JSON.stringify({
    [filePanel]: { parent: "panel-shared", x: source.x - shared.x + 60, y: source.y - shared.y + 25 },
  }));
  renderAt(`/sessions/${FILE}`, bridge());
  await canvasNode("optimizer");
  await waitFor(() => expect(position(filePanel)).toEqual({ x: source.x + 60, y: source.y + 25 }));
  // Its card moved with it, where it was in the panel.
  expect(position("optimizer")).toEqual({ x: member.x + 60, y: member.y + 25 });
}, 20_000);

test("a pin says what it needs, an output what it provides, pointed at or focused; its mark stays the size it was", async () => {
  renderAt(`/sessions/${FILE}`, editingBridge());
  await canvasNode("train");
  const needs = await screen.findByLabelText("Pin train.optimizer");
  expect(needs.style.width).toBe("10px");
  fireEvent.mouseEnter(needs);
  const tip = await screen.findByRole("tooltip");
  expect(within(tip).getByText("Needs optimizer")).toBeTruthy();
  expect(within(tip).getByText("Type and scope")).toBeTruthy();
  expect(within(tip).getByText("a resource")).toBeTruthy();
  expect(within(tip).getByText("Connection")).toBeTruthy();
  expect(within(tip).getByText(/filled by the role optimizer/)).toBeTruthy();
  fireEvent.mouseLeave(needs);
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  // By keyboard: an output says what it provides.
  const output = screen.getByLabelText("Output optimizer");
  fireEvent.focus(output);
  const provides = await screen.findByRole("tooltip");
  expect(within(provides).getByText("provides a resource")).toBeTruthy();
}, 20_000);

test("each step's card carries its number in the run order; pointed at, it lights its card", async () => {
  localStorage.clear();
  renderAt(`/sessions/${FILE}`, bridge());
  await canvasNode("train");
  const ribbon = screen.getByRole("group", { name: "Run order" });
  expect(ribbon).toBeTruthy();
  const numbers = [screen.getByRole("button", { name: "train runs 1st" }), screen.getByRole("button", { name: "evaluate runs 2nd" })];
  expect(numbers.map((number) => number.textContent)).toEqual(["1", "2"]);
  const card = () => document.querySelector<HTMLElement>('.react-flow__node[data-id="evaluate"]')!;
  fireEvent.focus(numbers[1]!);
  await waitFor(() => expect(card().style.outline).toContain("yellow"));
  fireEvent.blur(numbers[1]!);
  await waitFor(() => expect(card().style.outline).toBe(""));
  expect(screen.queryByRole("button", { name: "Order wires" })).toBeNull();
}, 20_000);

test("the iteration is laid out: an earlier place of a step or an inner frame is not used, the whole is moved as one", async () => {
  const at = (id: string) => {
    const [, x, y] = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(
      document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!.style.transform)!;
    return { x: Number(x), y: Number(y) };
  };
  const ids = ["tier-outermost", "checkpointer", "ema", "train", "evaluate"];
  localStorage.clear();
  renderAt(`/sessions/${FILE}`, bridge());
  await canvasNode("train");
  const laid = new Map(ids.map((id) => [id, at(id)]));
  const widthOf = () => document.querySelector<HTMLElement>('.react-flow__node[data-id="tier-outermost"]')!.style.width;
  const width = widthOf();
  expect(screen.queryByLabelText(/^Resize /)).toBeNull();
  expect(document.querySelector('.react-flow__node[data-id="tier-outermost"]')!.className).toContain("draggable");
  for (const id of ids.slice(1)) expect(document.querySelector(`.react-flow__node[data-id="${id}"]`)!.className).not.toContain("draggable");
  cleanup();
  localStorage.setItem(`naavik.canvas.v1:${FILE}`, JSON.stringify({ evaluate: { x: 500, y: 90 }, ema: { x: 300, y: 80, width: 2000, height: 2000 },
    "tier-outermost": { x: 700, y: 900, width: 3000, height: 3000 } }));
  renderAt(`/sessions/${FILE}`, bridge());
  await canvasNode("train");
  expect(at("tier-outermost")).toEqual({ x: 700, y: 900 });
  expect(widthOf()).toBe(width);
  const by = { x: 700 - laid.get("tier-outermost")!.x, y: 900 - laid.get("tier-outermost")!.y };
  for (const id of ids) {
    expect(at(id).x, id).toBeCloseTo(laid.get(id)!.x + by.x);
    expect(at(id).y, id).toBeCloseTo(laid.get(id)!.y + by.y);
  }
}, 20_000);

test("a component says, at each line out of it, what the line fills", async () => {
  renderAt(`/sessions/${FILE}`, editingBridge());
  await canvasNode("train");
  const out = await screen.findByLabelText("Output optimizer to train.optimizer");
  fireEvent.focus(out);
  expect(within(await screen.findByRole("tooltip")).getByText("fills optimizer of train")).toBeTruthy();
}, 20_000);

test("launching a session asks what it runs with; the choices remembered (not the note) start the next launch, unless forgotten", async () => {
  let hosts = ["cluster", "here"];
  const answer = (url: URL, sent: Sent) =>
    url.pathname === "/api/v1/hosts"
      ? json({ warnings: [], items: hosts.map((name) => ({ name, transport: "local", scheduler: "host", problem: null })) })
      : url.pathname === "/api/v1/operations/launch/prepare"
        ? json({ code: "failed", message: "stop here", problems: [] }, 400)
        : bridge()(url, sent);
  const ask = async () => {
    const view = renderAt(`/sessions/${FILE}`, answer);
    await canvasNode("train");
    const launch = await within(await screen.findByLabelText("Session bar")).findByRole("button", { name: "Launch" });
    await waitFor(() => expect((launch as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(launch);
    const dialog = await screen.findByRole("dialog", { name: "Launch with" });
    await waitFor(() => expect((within(dialog).getByRole("button", { name: "Preview" }) as HTMLButtonElement).disabled).toBe(false));
    // Nothing is prepared before the choices are made.
    expect(posted(view.sent, "/api/v1/operations/launch/prepare")).toHaveLength(0);
    return { dialog, ...view };
  };
  const go = async ({ dialog, sent }: Awaited<ReturnType<typeof ask>>) => {
    // The GPUs and host chosen are checked against the session first (Preview waits for it).
    const proceed = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Preview" });
    await waitFor(() => expect(proceed.disabled).toBe(false));
    fireEvent.click(proceed);
    await waitFor(() => expect(posted(sent, "/api/v1/operations/launch/prepare")).toHaveLength(1));
    cleanup();
    return posted(sent, "/api/v1/operations/launch/prepare")[0]!.body;
  };
  const first = await ask();
  fireEvent.click(within(first.dialog).getByLabelText("Host", { selector: "input" }));
  fireEvent.click(await screen.findByRole("option", { name: "cluster", hidden: true }));
  fireEvent.change(within(first.dialog).getByLabelText("GPUs"), { target: { value: "2" } });
  fireEvent.change(within(first.dialog).getByLabelText("Time limit: hours"), { target: { value: "2" } });
  fireEvent.change(within(first.dialog).getByLabelText("Note"), { target: { value: "a try" } });
  fireEvent.click(within(first.dialog).getByLabelText("Remember these choices"));
  expect(await go(first)).toMatchObject({ host: "cluster", gpus: 2, walltime: "02:00:00", note: "a try", code_from: null, fresh_env: false });

  // Remembered, less the note; a host no longer listed is said and not used.
  hosts = ["here"];
  const second = await ask();
  expect(within(second.dialog).getByText(/cluster is no longer in the hosts file/)).toBeTruthy();
  fireEvent.click(within(second.dialog).getByLabelText("Remember these choices"));
  expect(await go(second)).toMatchObject({ host: null, gpus: 2, walltime: "02:00:00", note: null });

  // Unticked: forgotten.
  expect(await go(await ask())).toMatchObject({ host: null, gpus: null, walltime: null });
}, 30_000);

test("a component's dialog says which sessions use it", async () => {
  renderAt(`/sessions/${FILE}`, bridge());
  fireEvent.click(await canvasNode("optimizer"));
  expect(within(await screen.findByRole("dialog")).getByLabelText("Where it is used").textContent).toBe("Shared by 2 sessions");
}, 15_000);

test("checkpoint imports carry their entry and unavailable imports have their own canvas node", () => {
  const entry = "import_components.model[0]";
  const graph = { ...GRAPH, imported: [{ instance: "model", entry }],
    import_previews: [
      { entry, path: ["import_components", "model", 0], checkpoint: "first", problem: null },
      { entry: "import_components.model[1]", path: ["import_components", "model", 1], checkpoint: "second", problem: "missing" },
    ] };
  const layout = canvasLayout({ graph, base: SESSION, sessionFile: FILE, components: COMPONENTS, files: undefined, changed: [] });

  expect(layout.nodes.find(({ id }) => id === "model")).toMatchObject({
    entry: ["import_components", "model", 0], checkpointImport: { checkpoint: "first" },
  });
  expect(layout.nodes.find(({ id }) => id === "import:import_components.model[1]")).toMatchObject({
    label: "import_components.model[1]", checkpointImport: { checkpoint: "second", problem: "missing" },
  });
  expect(layout.nodes.some(({ id }) => id === "train")).toBe(true);
});

describe("what an import brings in with the component it names", () => {
  const entry = "import_components.model";
  const graph = { ...GRAPH, imported: [{ instance: "optimizer", entry }, { instance: "model", entry }],
    nodes: GRAPH.nodes.map((node) => node.name === "model" ? { ...node, imported_config: { width: 384, layers: [1, 2] } } : node),
    import_previews: [{ entry, path: ["import_components", "model"], checkpoint: "runs/a", problem: null, at_launch: null, instance: "model" }] };

  test("only the component imported has the import's entry, and its changes", () => {
    const layout = canvasLayout({ graph, base: SESSION, sessionFile: FILE, components: COMPONENTS, files: undefined,
      changed: ["import_components.model.checkpoint"] });
    const [named, brought] = ["model", "optimizer"].map((id) => layout.nodes.find((node) => node.id === id)!);
    expect(named).toMatchObject({ entry: ["import_components", "model"], changed: 1 });
    expect(named!.importedWith).toBeUndefined();
    expect(brought).toMatchObject({ importedWith: "model", changed: 0 });
    expect(brought!.entry).toBeUndefined();
  });

  test("its checkpoint is chosen on the component imported, which the others lead to", async () => {
    const answer = bridge(() => json(graph));
    renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === `/api/v1/configs/${FILE}`
      ? json({ ...VIEW, session: { ...(SESSION as object), entries: [...(SESSION as unknown as { entries: unknown[] }).entries,
        ...(mapping([["import_components", mapping([["model", mapping([["checkpoint", scalar("runs/a", "str")]])]])]] as never) as unknown as { entries: unknown[] }).entries] } })
      : answer(url, request));
    fireEvent.click(await canvasNode("optimizer"));
    const brought = await screen.findByRole("dialog", { name: "optimizer" });
    expect(within(brought).getByLabelText("Imported with").textContent).toContain("Imported with model from runs/a");
    expect(within(brought).getByText("No file: its settings come from the checkpoint.")).toBeTruthy();
    expect(within(brought).queryByLabelText(/checkpoint$/)).toBeNull();
    expect(within(brought).queryByRole("button", { name: "Remove the import" })).toBeNull();

    expect(within(brought).getByText(/could not be read from the checkpoint/)).toBeTruthy();       // no record of it here
    fireEvent.click(within(brought).getByRole("button", { name: "Open model" }));
    const named = await screen.findByRole("dialog", { name: "model" });
    expect(within(named).getByRole("button", { name: "Remove the import" })).toBeTruthy();
    expect(within(named).queryByLabelText("Imported with")).toBeNull();
    // What it was saved with is shown, not edited.
    const saved = within(named).getByLabelText("Config from the checkpoint");
    expect(within(saved).getAllByRole("row").map((row) => row.textContent)).toEqual(["width384", "layers[1,2]"]);
    expect(within(saved).queryByRole("textbox")).toBeNull();
    expect((await within(named).findAllByLabelText(/checkpoint$/)).length).toBeGreaterThan(0);
  }, 15_000);
});

test("session settings a shared file sets stop the launch until moved into the sessions, in one change", async () => {
  const sharedSettings = {
    message: `${SHARED} sets session_config, and ${FILE} includes it`, kind: "invalid_value",
    location: { file: SHARED, path: ["session_config"] },
  };
  const answer = bridge();
  const { sent } = renderAt(`/sessions/${FILE}`, (url, body) =>
    url.pathname === `/api/v1/configs/${FILE}` ? json({ ...VIEW, launch_problems: [sharedSettings] }) : answer(url, body));

  // An error of the session settings: the way to fix it is in the canvas's list of errors.
  fireEvent.click(await screen.findByRole("button", { name: "Errors and warnings: 1 error" }, { timeout: 4000 }));
  const notice = await screen.findByLabelText("Session settings in a shared file");
  expect(within(notice).getByText(SHARED)).toBeTruthy();
  fireEvent.click(within(notice).getByRole("button", { name: "Move session settings into the sessions" }));

  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText(/session settings moved out of/)).toBeTruthy();
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits/plan").at(-1)?.body).toEqual({
    session_file: FILE,
    sources: [{ path: FILE, sha256: "s1" }, { path: SHARED, sha256: "s2" }],
    changes: [{ kind: "move_session_settings_into_sessions", file: SHARED }],
  }));
  expect(screen.queryByLabelText("Session settings in a shared file")).toBeNull();
  fireEvent.click(within(changes).getByLabelText("Undo moving the session settings"));
  expect(await screen.findByLabelText("Session settings in a shared file")).toBeTruthy();
}, 15_000);

test("everything a shared file sets besides components is named, and moved by one change", async () => {
  const setting = (key: string) => ({ message: `${SHARED} sets ${key}, and ${FILE} includes it`, kind: "invalid_value",
    location: { file: SHARED, path: [key] } });
  const answer = bridge();
  const { sent } = renderAt(`/sessions/${FILE}`, (url, body) => url.pathname === `/api/v1/configs/${FILE}`
    ? json({ ...VIEW, launch_problems: [setting("role_bindings"), setting("import_components")] }) : answer(url, body));

  fireEvent.click(await screen.findByRole("button", { name: /^Errors and warnings: / }, { timeout: 4000 }));
  const notice = await screen.findByLabelText("Session settings in a shared file");
  expect(within(notice).getByText("role_bindings, import_components")).toBeTruthy();
  fireEvent.click(within(notice).getByRole("button", { name: "Move session settings into the sessions" }));
  await waitFor(() => expect((posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: unknown[] }).changes)
    .toEqual([{ kind: "move_session_settings_into_sessions", file: SHARED }]));
}, 15_000);

test("an edit's refusal is shortened between words, without its place in the request", async () => {
  const reason = `optimizer cannot leave a shared file that sets role_bindings: ${"session settings belong to each session ".repeat(4)}`.trim();
  const answer = editingBridge();
  renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/session-edits/plan"
    ? json({ problems: [{ message: `changes[0]: ${reason}`, kind: "invalid_value", location: null }], checks: [], placed: [], would_write: [], saveable: false })
    : answer(url, request));
  fireEvent.click(await canvasNode("optimizer"));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Copy to this session" }));

  const changes = await screen.findByRole("region", { name: "Changes" });
  const shown = await within(changes).findByText(/^optimizer cannot leave a shared file .*…$/, {}, { timeout: 4000 });
  expect(reason.startsWith(`${shown.textContent!.slice(0, -1)} `)).toBe(true);
}, 15_000);

test("a campaign's session links back to the campaign's sessions", async () => {
  const answer = editingBridge();
  renderAt(`/sessions/${FILE}`, (url, request) => url.pathname === "/api/v1/campaigns"
    ? json([{ name: "vit", folder: "configs", sessions: [FILE], missions: [], shared_components: [] }]) : answer(url, request));
  expect((await screen.findByRole("link", { name: "Back to campaign vit" })).getAttribute("href")).toBe("/campaigns/vit?tab=sessions");
});

describe("a component a shared file gives is changed there, or copied into the session", () => {
  const LR = { path: "optimizer.lr", value: { text: "1e-3", tag: "float" } };
  const planned = (sent: (Sent & { url: URL })[]) => (posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: unknown[] } | undefined)?.changes;
  const lr = (dialog: HTMLElement) => within(dialog).getByLabelText<HTMLInputElement>("optimizer.lr");
  /** The bridge, the session's optimizer needing a component; `view` its session. */
  const wired = (view: unknown = VIEW) => {
    const answer = editingBridge();
    return (url: URL, request: Sent) => {
      if (url.pathname === `/api/v1/configs/${FILE}`) return json(view);
      if (url.pathname === "/api/v1/configs/resolve") return json({ ...(view as object), conflict: false });
      return url.pathname === "/api/v1/catalog/components" ? json([
        catalogEntry("train_step", "step", "project", [{ name: "optimizer", kind: "resource" }]),
        catalogEntry("adam", "resource", "project", [{ name: "schedule", kind: "resource" }]),
        catalogEntry("vit", "resource", "project"),
      ]) : answer(url, request);
    };
  };
  const wireSchedule = async () => {
    await canvasNode("optimizer");
    fireEvent.click(await screen.findByLabelText("Pin optimizer.schedule"));
    const pin = await screen.findByRole("dialog", { name: "optimizer needs schedule" });
    const row = within(pin).getAllByRole("row").find((item) => item.textContent?.startsWith("model"))!;
    fireEvent.click(within(row).getByRole("button", { name: "This component only" }));
  };
  const WIRE = { path: "optimizer.dependency_bindings.schedule", value: { text: "model", tag: "str" } };

  test("read-only until its shared file is edited, which says whom it reaches", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, bridge());
    fireEvent.click(await canvasNode("optimizer"));
    const dialog = await screen.findByRole("dialog");
    expect(lr(dialog).matches(":disabled")).toBe(true);
    expect(within(dialog).getByText(/used by 2 sessions/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Edit the shared file" }));
    expect(lr(dialog).matches(":disabled")).toBe(false);
    expect(within(dialog).getByText("configs/large.yaml")).toBeTruthy();
    fireEvent.change(lr(dialog), { target: { value: "1e-3" } });
    await waitFor(() => expect(planned(sent)).toEqual([{ override: LR, scope: "shared" }]));
  }, 15_000);

  test("copied and changed in one save; the copy undone, its changes go too", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, bridge());
    fireEvent.click(await canvasNode("optimizer"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy to this session" }));
    expect(lr(dialog).matches(":disabled")).toBe(false);
    fireEvent.change(lr(dialog), { target: { value: "1e-3" } });
    await waitFor(() => expect(planned(sent)).toEqual([
      { override: LR, scope: "this_session" }, { kind: "stop_taking_component", entry: "optimizer" }]));

    fireEvent.click(within(dialog).getByRole("button", { name: "undo" }));
    expect(lr(dialog).matches(":disabled")).toBe(true);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
  }, 15_000);

  test("one the session's file already changes, whole even, is copied or its changes dropped", async () => {
    // Every value from the session's own file: only the bridge knows a shared file gives it too.
    const kept = { ...VIEW, session: mapping([["session_config", mapping([["components_package", scalar("project.components", "str")]])],
      ["optimizer", mapping([["lr", scalar("3e-4", "float")]])], ["train", mapping([])]]),
      components: COMPONENTS.slice(0, 2), shared: { optimizer: [SHARED] } };
    const { sent } = renderAt(`/sessions/${FILE}`, wired(kept));
    expect(await screen.findByText("changed here", {}, { timeout: 4000 })).toBeTruthy();
    fireEvent.click(await canvasNode("optimizer"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Shared, with changes in this session")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Edit the shared file" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Drop this session's changes" }));
    await waitFor(() => expect(planned(sent)).toEqual([{ kind: "drop_session_changes", entry: "optimizer" }]));
    expect(lr(dialog).matches(":disabled")).toBe(true);
  }, 15_000);

  test("wiring one on the canvas asks where, and does nothing when cancelled", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, wired());
    await wireSchedule();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "This changes optimizer, shared" })).getByRole("button", { name: "Cancel" }));
    await tick();
    expect(posted(sent, "/api/v1/session-edits/plan")).toHaveLength(0);

    await wireSchedule();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "This changes optimizer, shared" })).getByRole("button", { name: "Copy to this session" }));
    await waitFor(() => expect(planned(sent)).toEqual([
      { override: WIRE, scope: "this_session" }, { kind: "stop_taking_component", entry: "optimizer" }]));
  }, 20_000);

  test("taken out of the session, its shared file stays as it is though it was being edited", async () => {
    const { sent } = renderAt(`/sessions/${FILE}`, bridge());
    fireEvent.click(await canvasNode("optimizer"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit the shared file" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove from the session" }));
    await waitFor(() => expect(planned(sent)).toEqual([{ override: { path: "optimizer", remove: true }, scope: "this_session" }]));
  }, 15_000);
});
