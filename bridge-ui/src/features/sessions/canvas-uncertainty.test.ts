import { expect, test } from "vitest";

import { canvasLayout, type ExecutionGraph, RUN_ORDER } from "./canvas";

const step = (name: string, order_unknown: string | null = null) => ({
  name, id: name, component: name, category: "step", requires: [], wraps: [], activates: [],
  reads: [], writes: [], cadence: null, keys_unknown: null, order_unknown, cadence_unknown: false,
});

test("a step whose place is not known is shown after steps whose order is known", () => {
  const graph = {
    session_type: "training", planned: true, problems: [], nodes: [step("forward", "keys need config"), step("load")],
    edges: [], role_bindings: [], consumer_bindings: [], imported: [], dataflow: [], setup: [],
    pre_iteration: [], steps: [{ node: "forward", method: "run" }, { node: "load", method: "run" }],
    post_iteration: [], teardown: [], max_iterations: 1, epochs: null, text: "",
  } as unknown as ExecutionGraph;
  const layout = canvasLayout({ graph, base: { kind: "mapping", entries: [] } as never,
    sessionFile: "session.yaml", components: [], files: undefined, changed: [] });
  expect(layout.nodes.filter((node) => node.kind === "step").map((node) => node.id)).toEqual(["load", "forward"]);
  expect(layout.nodes.find((node) => node.id === "forward")?.orderUnknown).toBe("keys need config");
  // Its order pending: no number, on its card or the ribbon.
  expect(layout.nodes.find((node) => node.id === "forward")?.marker?.number).toBeNull();
  expect(layout.nodes.find((node) => node.id === RUN_ORDER)?.markers?.map((marker) => [marker.step, marker.number]))
    .toEqual([["load", 1], ["forward", null]]);
  // It says why, as the bridge does.
  expect(layout.nodes.find((node) => node.id === RUN_ORDER)?.markers?.[1]?.reason).toBe("keys need config");
});

test("a step marked red has its number ringed red", () => {
  const graph = {
    session_type: "training", planned: true, problems: [], nodes: [step("load"), step("train")],
    edges: [], role_bindings: [], consumer_bindings: [], imported: [], dataflow: [], setup: [],
    pre_iteration: [], steps: [{ node: "load", method: "run" }, { node: "train", method: "run" }],
    post_iteration: [], teardown: [], max_iterations: 1, epochs: null, text: "",
  } as unknown as ExecutionGraph;
  const layout = canvasLayout({ graph, base: { kind: "mapping", entries: [] } as never,
    sessionFile: "session.yaml", components: [], files: undefined, changed: [], problemsOf: new Map([["train", ["missing lr"]]]) });
  expect(layout.nodes.find((node) => node.id === RUN_ORDER)?.markers?.map((marker) => [marker.step, marker.number, marker.problem ?? false]))
    .toEqual([["load", 1, false], ["train", 2, true]]);
});
