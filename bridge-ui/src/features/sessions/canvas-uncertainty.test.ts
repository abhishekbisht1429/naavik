import { expect, test } from "vitest";

import { canvasLayout, type ExecutionGraph } from "./canvas";

const step = (name: string, keys_unknown: string | null = null) => ({
  name, id: name, component: name, category: "step", requires: [], wraps: [], activates: [],
  reads: [], writes: [], cadence: null, keys_unknown, cadence_unknown: false,
});

test("a step with unknown reads is shown after steps whose order is known", () => {
  const graph = {
    session_type: "training", planned: true, problems: [], nodes: [step("forward", "keys need config"), step("load")],
    edges: [], role_bindings: [], consumer_bindings: [], imported: [], dataflow: [], setup: [],
    pre_iteration: [], steps: [{ node: "forward", method: "run" }, { node: "load", method: "run" }],
    post_iteration: [], teardown: [], max_iterations: 1, epochs: null, text: "",
  } as unknown as ExecutionGraph;
  const layout = canvasLayout({ graph, base: { kind: "mapping", entries: [] } as never,
    sessionFile: "session.yaml", components: [], files: undefined, changed: [] });
  expect(layout.nodes.filter((node) => node.kind === "step").map((node) => node.id)).toEqual(["load", "forward"]);
  expect(layout.nodes.find((node) => node.id === "forward")?.orderUnknown).toContain("config reads");
  // Its order pending: no number and no wire, under the strip's break.
  expect(layout.nodes.find((node) => node.id === "forward")?.runOrder).toBeNull();
  expect(layout.edges.filter((edge) => edge.kind === "order").map((edge) => edge.source)).toEqual(["load"]);
  expect(layout.nodes.find((node) => node.id === "run-order")?.markers?.map((marker) => [marker.step, marker.number]))
    .toEqual([["load", 1], ["forward", null]]);
});

test("a step marked red has its marker on the run order strip ringed red", () => {
  const graph = {
    session_type: "training", planned: true, problems: [], nodes: [step("load"), step("train")],
    edges: [], role_bindings: [], consumer_bindings: [], imported: [], dataflow: [], setup: [],
    pre_iteration: [], steps: [{ node: "load", method: "run" }, { node: "train", method: "run" }],
    post_iteration: [], teardown: [], max_iterations: 1, epochs: null, text: "",
  } as unknown as ExecutionGraph;
  const layout = canvasLayout({ graph, base: { kind: "mapping", entries: [] } as never,
    sessionFile: "session.yaml", components: [], files: undefined, changed: [], problemsOf: new Map([["train", ["missing lr"]]]) });
  expect(layout.nodes.find((node) => node.id === "run-order")?.markers?.map((marker) => [marker.step, marker.number, marker.problem ?? false]))
    .toEqual([["load", 1, false], ["train", 2, true]]);
});
