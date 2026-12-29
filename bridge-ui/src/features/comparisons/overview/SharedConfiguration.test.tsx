import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { forgetRemembered } from "../../../ui/kept";
import type { Overview } from "./overview";
import { overviewAnswer } from "./overviewTesting";
import { SharedConfiguration } from "./SharedConfiguration";

afterEach(() => { cleanup(); forgetRemembered(); });

type Shared = Overview["shared"][number];

const shared = (component: string | null, path: string[], value: unknown, change: Partial<Shared> = {}): Shared => ({
  component, path, address: component ? `${component}: ${path.join(".")}` : path.join("."), value, present: true, default: false,
  origin: { kind: "session", file: "configs/train.yaml", at: null, as_written: null }, source: false, ...change,
});

/** The test mission with a few more settings shared: of the session, and of the optimizer (one a default). */
const SHARED = [
  shared(null, ["session_config", "max_iterations"], 10),
  shared("optimizer", ["optimizer", "type"], "AdamW"),
  shared("optimizer", ["optimizer", "kwargs", "eps"], 1e-8, { default: true, origin: { kind: "default", file: null, at: "AdamW's default", as_written: null } }),
];

/** Enough settings of one more component for the tree to be long. */
const MANY = Array.from({ length: 30 }, (_, index) => shared("model", ["layers", `width_${index}`], 64 + index));

function show(overview: Overview, onFold?: () => void) {
  render(<MantineProvider env="test"><SharedConfiguration overview={overview} onFold={onFold} /></MantineProvider>);
  return within(screen.getByRole("region", { name: "What every configuration is made of" }));
}

const fold = (panel: ReturnType<typeof show>, component: string) => within(panel.getByRole("group", { name: component })).getByRole("button");

test("the head says how many settings are shared, how many vary and how many components there are; the session files are named", () => {
  const panel = show(overviewAnswer({ shared: SHARED }));
  expect(panel.getByText(/^Shared · /)).toBeTruthy();
  expect(panel.getByLabelText("Its counts").textContent).toBe("3 shared · 2 vary · 2 components");
  expect(panel.getByLabelText("Its session files").textContent).toBe("session files: train.yaml, attn.yaml");
});

test("every component is there with how many settings it has, the session's own entries first", () => {
  const panel = show(overviewAnswer({ shared: SHARED }));
  expect(panel.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["session settings", "optimizer", "fine_tuned_model"]);
  expect(fold(panel, "optimizer").textContent).toContain("3 settings");
  expect(fold(panel, "optimizer").textContent).toContain("1 varies");
  expect(fold(panel, "session settings").textContent).toContain("1 setting");
});

test("a shared setting is under its component with its value and where it comes from; a default says so", () => {
  const panel = show(overviewAnswer({ shared: SHARED }));
  const optimizer = within(panel.getByRole("group", { name: "optimizer" }));
  const type = within(optimizer.getByLabelText("optimizer: optimizer.type"));
  expect(type.getByText("AdamW")).toBeTruthy();
  expect(type.getByText("session file").getAttribute("title")).toBe("configs/train.yaml");
  const eps = within(optimizer.getByLabelText("optimizer: optimizer.kwargs.eps"));
  expect(eps.getByText("1e-8")).toBeTruthy();
  expect(eps.getByText("default").getAttribute("title")).toBe("AdamW's default");
  // A setting of the session is not under a component.
  expect(optimizer.queryByLabelText("session_config.max_iterations")).toBeNull();
  expect(within(panel.getByRole("group", { name: "session settings" })).getByLabelText("session_config.max_iterations").textContent).toContain("10");
});

test("a setting the configurations differ in is in its place, marked as varying, with its values", () => {
  const panel = show(overviewAnswer({ shared: SHARED }));
  const lr = panel.getByLabelText("optimizer: optimizer.kwargs.lr");
  expect(panel.getByRole("group", { name: "optimizer" }).contains(lr)).toBe(true);
  expect(lr.textContent).toContain("varies");
  expect(lr.textContent).toContain("1e-3 | 3e-4");
  expect(lr.textContent).toContain("recipes change it");
  expect(panel.getByLabelText("fine_tuned_model: frozen").textContent).toContain("session files differ");
});

test("a component folds and opens again, and the panel is as it was left when it is shown again", () => {
  const panel = show(overviewAnswer({ shared: SHARED }));
  expect(fold(panel, "optimizer").getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(fold(panel, "optimizer"));
  expect(fold(panel, "optimizer").getAttribute("aria-expanded")).toBe("false");
  expect(panel.queryByLabelText("optimizer: optimizer.type")).toBeNull();
  expect(panel.getByLabelText("fine_tuned_model: frozen")).toBeTruthy();
  // Another configuration was selected and the hub clicked again.
  cleanup();
  const again = show(overviewAnswer({ shared: SHARED }));
  expect(fold(again, "optimizer").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(fold(again, "optimizer"));
  expect(again.getByLabelText("optimizer: optimizer.type")).toBeTruthy();
});

test("a long configuration starts folded but for the components with a varying setting, and each still says its count", () => {
  const panel = show(overviewAnswer({ shared: [...SHARED, ...MANY] }));
  expect(fold(panel, "model").getAttribute("aria-expanded")).toBe("false");
  expect(fold(panel, "model").textContent).toContain("30 settings");
  expect(panel.queryByLabelText("model: layers.width_3")).toBeNull();
  expect(fold(panel, "optimizer").getAttribute("aria-expanded")).toBe("true");
  expect(panel.getByLabelText("optimizer: optimizer.kwargs.lr")).toBeTruthy();
  fireEvent.click(fold(panel, "model"));
  expect(panel.getByLabelText("model: layers.width_3").textContent).toContain("67");
});

test("a long configuration has a filter over addresses and values: the components with a match open, with how many", () => {
  const panel = show(overviewAnswer({ shared: [...SHARED, ...MANY] }));
  fireEvent.change(panel.getByLabelText("Filter the settings"), { target: { value: "width_2" } });
  // width_2 and width_20 to width_29.
  expect(panel.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["model"]);
  expect(fold(panel, "model").textContent).toContain("11 of 30");
  expect(panel.getByLabelText("model: layers.width_21")).toBeTruthy();
  expect(panel.queryByLabelText("model: layers.width_3")).toBeNull();
  // By a value.
  fireEvent.change(panel.getByLabelText("Filter the settings"), { target: { value: "adamw" } });
  expect(panel.getByLabelText("optimizer: optimizer.type")).toBeTruthy();
  expect(panel.queryByLabelText("optimizer: optimizer.kwargs.lr")).toBeNull();
  fireEvent.change(panel.getByLabelText("Filter the settings"), { target: { value: "no such thing" } });
  expect(panel.getByText(/no setting has “no such thing”/)).toBeTruthy();
  // Cleared: as before it.
  fireEvent.change(panel.getByLabelText("Filter the settings"), { target: { value: "" } });
  expect(fold(panel, "model").getAttribute("aria-expanded")).toBe("false");
  expect(fold(panel, "optimizer").getAttribute("aria-expanded")).toBe("true");
});

test("a short configuration has no filter", () => {
  const panel = show(overviewAnswer({ shared: SHARED }));
  expect(panel.queryByLabelText("Filter the settings")).toBeNull();
});

test("one configuration, nothing to compare: its settings are still the tree", () => {
  const answer = overviewAnswer();
  const panel = show({ ...answer, facts: [], configurations: answer.configurations.slice(0, 1), starts: answer.starts.slice(0, 1), shared: SHARED });
  expect(panel.getByLabelText("Its counts").textContent).toBe("3 shared · 1 component");
  expect(panel.getByLabelText("Its session files").textContent).toBe("session file: train.yaml");
  expect(panel.getByLabelText("optimizer: optimizer.type").textContent).toContain("AdamW");
});

test("no setting known: the panel says so", () => {
  const panel = show(overviewAnswer({ shared: [], facts: [] }));
  expect(panel.getByText(/No setting is known/)).toBeTruthy();
});

test("it has the panel's fold control where it is given one", () => {
  const onFold = vi.fn();
  const panel = show(overviewAnswer({ shared: SHARED }), onFold);
  fireEvent.click(panel.getByRole("button", { name: "Fold this panel" }));
  expect(onFold).toHaveBeenCalledTimes(1);
  cleanup();
  expect(show(overviewAnswer({ shared: SHARED })).queryByRole("button", { name: "Fold this panel" })).toBeNull();
});

test("the components the overview lists are all there in its order: what each is, which configurations have one not all have, one with no settings", () => {
  const everywhere = [true, true, true, true];
  const panel = show(overviewAnswer({ shared: SHARED, within: [shared("ema", ["decay"], 0.999)], components: [
    { name: "fine_tuned_model", component: "VisionTransformer", present: everywhere },
    { name: "optimizer", component: "optimizer", present: everywhere },
    { name: "ema", component: "ExponentialAverage", present: [false, true, false, true] },
    { name: "logger", component: "ConsoleLogger", present: everywhere },
  ] }));
  expect(panel.getAllByRole("group").map((group) => group.getAttribute("aria-label")))
    .toEqual(["session settings", "fine_tuned_model", "optimizer", "ema", "logger"]);
  expect(panel.getByLabelText("Its counts").textContent).toBe("3 shared · 2 vary · 1 not in all · 4 components (1 not in all)");
  expect(fold(panel, "fine_tuned_model").textContent).toContain("VisionTransformer");
  // The registered component is its name: said once, and a component every configuration has says nothing of which.
  expect(fold(panel, "optimizer").textContent).toBe("▾optimizer1 varies3 settings");
  expect(fold(panel, "ema").textContent).toContain("ExponentialAverage");
  expect(fold(panel, "ema").textContent).toContain("only in A1, B1");
  // Nothing of its own to open: it is there, and is no control.
  const logger = panel.getByRole("group", { name: "logger" });
  expect(logger.textContent).toBe("loggerConsoleLoggerno settings of its own");
  expect(within(logger).queryByRole("button")).toBeNull();
});
