import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { json } from "../../../api/testing";
import { componentsAnswer, renderFiles } from "./componentsTesting";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const words = async () => within(await screen.findByLabelText("The components of train and attn, in words"));
const names = (list: HTMLElement) => within(list).getAllByRole("listitem").map((item) => item.textContent);

test("two files: what both have and is the same, what differs with how many settings, and what only one has under its name", async () => {
  const { graphs, scene, sent } = renderFiles(2);

  const said = await words();
  expect(names(said.getByRole("list", { name: "the same in both" }))).toEqual(["session settings", "event_emitter", "data_recorder"]);
  expect(names(said.getByRole("list", { name: "settings differ" }))).toEqual(["checkpointer 1 setting"]);
  expect(names(said.getByRole("list", { name: "only in attn" }))).toEqual(["forward_context", "backward"]);
  expect(said.queryByRole("list", { name: "only in train" })).toBeNull();
  expect(screen.getByLabelText("How to read the drawing").textContent).toMatch(/a glow: its settings differ.*inside a ring: only that side has it.*a dashed arrow: only one has it/);

  // Asked as the sides are: the same sides, in a body.
  expect(sent.find((each) => each.url.pathname === "/api/v1/comparisons/components")?.body).toEqual({
    side: ["train=file:configs/train.yaml", "attn=file:configs/attn.yaml"],
  });

  // The drawing: every component named, the one that differs glowing with its count, attn's own in attn's ring.
  await waitFor(() => expect(graphs.drawings).toHaveLength(1));
  const dot = (id: string) => scene().dots.find((each) => each.id === id)!;
  expect(scene().dots.every((each) => each.named && !each.dimmed)).toBe(true);
  expect(dot("component:checkpointer")).toMatchObject({ name: "checkpointer ①", rings: [] });
  expect(dot("component:checkpointer").glow).toHaveLength(1);
  expect(dot("component:checkpointer").says).toContain("1 setting differs");
  expect(dot("component:event_emitter")).toMatchObject({ name: "event_emitter", glow: [], rings: [] });
  expect(dot("component:event_emitter").says).toContain("the same in both");
  expect(scene().rings.map((ring) => ring.name)).toEqual(["attn"]);
  expect(dot("component:backward").rings).toEqual(dot("component:forward_context").rings);
  expect(dot("component:backward").rings).toEqual([scene().rings[0]!.id]);
  const line = (source: string, target: string) => scene().lines.find((each) => each.source === source && each.target === target)!;
  expect(line("component:checkpointer", "component:event_emitter")).toMatchObject({ says: "needs", dashed: false });
  expect(line("component:backward", "component:forward_context")).toMatchObject({ says: "needs, only one has it", dashed: true });
  // The legend: the kinds' colours, and each arrow drawn.
  const legend = within(screen.getByRole("region", { name: "Legend" }));
  expect(within(legend.getByRole("list", { name: "Lines" })).getAllByRole("listitem").map((item) => item.getAttribute("aria-label")))
    .toEqual(expect.arrayContaining(["needs", "needs, only one has it"]));
  for (const kind of ["Steps", "Hooks", "Resources", "Session settings"]) expect(legend.getByText(new RegExp(kind))).toBeTruthy();
});

test("a component selected: which sides have it, each side's value of what differs and what sets it, the rest in a line, and what it is joined to", async () => {
  const { graphs, scene } = renderFiles(2);
  const said = await words();
  await waitFor(() => expect(graphs.drawings).toHaveLength(1));
  expect(screen.queryByLabelText("Selected")).toBeNull();

  fireEvent.click(within(said.getByRole("list", { name: "settings differ" })).getByRole("button", { name: /checkpointer/ }));
  const panel = within(await screen.findByLabelText("Selected"));
  expect(panel.getByText("Checkpointer")).toBeTruthy();
  expect(panel.getByLabelText("Which sides have it").textContent).toBe("in train and in attn");
  const differs = panel.getByLabelText("What differs").textContent;
  expect(differs).toContain("checkpointer: every_n_steps");
  expect(differs).toContain("train500 [session: configs/train.yaml]");
  expect(differs).toContain("attn100 [session: configs/attn.yaml]");
  expect(panel.getByLabelText("What is the same").textContent).toBe("Its other settings are the same in train and attn.");
  expect(panel.getByLabelText("needs").textContent).toBe("needs: event_emitter");
  expect(panel.getByLabelText("read by").textContent).toBe("read by: backward (1 key: loss) (only in attn)");
  expect(scene().dots.find((each) => each.id === "component:checkpointer")!.lit).toBe(true);

  // What it needs selects that component: the same in both, needed by two.
  fireEvent.click(panel.getByRole("button", { name: "event_emitter" }));
  await waitFor(() => expect(panel.getByLabelText("Component event_emitter")).toBeTruthy());
  expect(panel.getByLabelText("What is the same").textContent).toBe("Every setting of it is the same in train and attn.");
  expect(panel.queryByLabelText("What differs")).toBeNull();
  expect(panel.getByLabelText("needed by").textContent).toBe("needed by: checkpointer, data_recorder");

  // A dot clicked in the drawing: one only attn has.
  act(() => graphs.drawings[0]!.select("component:backward"));
  await waitFor(() => expect(panel.getByLabelText("Component backward")).toBeTruthy());
  expect(panel.getByLabelText("Which sides have it").textContent).toBe("only in attn, not in train");
  expect(panel.getByLabelText("needs").textContent).toBe("needs: forward_context");
  expect(within(said.getByRole("list", { name: "only in attn" })).getByRole("button", { name: "backward" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(panel.getByRole("button", { name: "close" }));
  await waitFor(() => expect(screen.queryByLabelText("Selected")).toBeNull());
});

test("what the bridge could not read of a side's components is said, quietly", async () => {
  const note = "attn: its components are those its session lists, without what joins them (its code cannot be planned here)";
  renderFiles(2, componentsAnswer(2, [note]));
  expect(within(await screen.findByRole("list", { name: "Notes on the components" })).getByText(note)).toBeTruthy();
});

test("components that cannot be read are said so; the table of what differs is there all the same", async () => {
  renderFiles(2, null);
  expect((await screen.findByRole("alert")).textContent).toMatch(/^The components cannot be read: /);
  fireEvent.click(screen.getByRole("radio", { name: "Table" }));
  expect(within(screen.getByRole("table", { name: "What the sides' components differ in" })).getByRole("row", { name: "checkpointer: every_n_steps" })).toBeTruthy();
});

test("three files: every side on one picture, who agrees on what varies, and the baseline with the side in focus drawn", async () => {
  const { graphs, scene } = renderFiles(3);
  const picture = within(await screen.findByRole("group", { name: "The sides, each joined to those it differs least from" }));

  // Each joined to the side it differs least from, how many settings apart on the line; the two drawn below pressed.
  expect(picture.getAllByRole("button").map((line) => [line.getAttribute("aria-label"), line.getAttribute("aria-pressed")])).toEqual([
    ["train and attn: 2 settings apart", "true"], ["train and quick: 1 setting apart", "false"],
  ]);
  expect(picture.getAllByRole("img").map((side) => side.getAttribute("aria-label"))).toEqual([
    "train, never run, baseline", "attn, never run, in focus", "quick, never run",
  ]);
  expect(screen.getByLabelText("The two sides drawn").textContent).toBe("train against attn · the baseline and the side in focus");

  // Who agrees: the sides in groups, a line each; a component only some have says which.
  const varies = within(screen.getByLabelText("What varies, and who agrees"));
  const agree = (name: string) => names(varies.getByRole("list", { name: `Who agrees on ${name}` }));
  expect(agree("checkpointer")).toEqual(["train · quick", "attn"]);
  expect(agree("session settings")).toEqual(["train · attn", "quick"]);
  expect(agree("forward_context")).toEqual(["attn only"]);
  expect(await varies.findByText("2 the same in all 3")).toBeTruthy();

  // One picked colours the sides by its groups, and is selected in the drawing below.
  await waitFor(() => expect(graphs.drawings).toHaveLength(1));
  fireEvent.click(varies.getByRole("button", { name: /^checkpointer/ }));
  expect(picture.getAllByRole("img").map((side) => side.getAttribute("aria-label"))).toEqual([
    "train, never run, baseline, agrees with quick on checkpointer", "attn, never run, in focus, alone on checkpointer",
    "quick, never run, agrees with train on checkpointer",
  ]);
  expect(within(await screen.findByLabelText("Selected")).getByLabelText("Which sides have it").textContent)
    .toBe("in train and in attnof all 3 sides: in train, attn and quick");
  expect(scene().dots.find((each) => each.id === "component:checkpointer")!.lit).toBe(true);
  fireEvent.click(varies.getByRole("button", { name: /^forward_context/ }));
  expect(picture.getByRole("img", { name: /^quick/ }).getAttribute("aria-label")).toBe("quick, never run, without forward_context");
});

test("three files: a line picked on the picture shows its two sides below, until the baseline and the side in focus are asked again", async () => {
  renderFiles(3);
  const picture = within(await screen.findByRole("group", { name: "The sides, each joined to those it differs least from" }));
  fireEvent.click(picture.getByRole("button", { name: "train and quick: 1 setting apart" }));

  expect(screen.getByLabelText("The two sides drawn").textContent).toMatch(/^train against quick · the two sides of the line picked/);
  const said = within(await screen.findByLabelText("The components of train and quick, in words"));
  expect(names(said.getByRole("list", { name: "settings differ" }))).toEqual(["session settings 1 setting"]);
  expect(names(said.getByRole("list", { name: "the same in both" }))).toEqual(["event_emitter", "checkpointer", "data_recorder"]);
  // What attn alone has is on neither of the two: not drawn.
  expect(said.queryByText("backward")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "the baseline and the side in focus again" }));
  expect(await screen.findByLabelText("The components of train and attn, in words")).toBeTruthy();
});

test("the table: components down, every side across, each setting that differs a row, the same ones in a count", async () => {
  renderFiles(3);
  await words();
  fireEvent.click(screen.getByRole("radio", { name: "Table" }));

  const table = within(screen.getByRole("table", { name: "What the sides' components differ in" }));
  expect(table.getAllByRole("columnheader").map((heading) => heading.getAttribute("aria-label")).filter(Boolean))
    .toEqual(["train: 0 experiments", "attn: 0 experiments", "quick: 0 experiments"]);
  const cells = (row: string) => within(table.getByRole("row", { name: row })).getAllByRole("cell").slice(1).map((cell) => cell.textContent);
  expect(cells("checkpointer: every_n_steps")).toEqual(["500session file", "100session file", "500session file"]);
  expect(cells("max_steps")).toEqual(["1000session file", "1000session file", "50session file"]);
  expect(cells("backward: clip")).toEqual(["—", "1session file", "—"]);
  expect(cells("component forward_context")).toEqual(["—", "has it", "—"]);
  expect(table.getByText("session settings")).toBeTruthy();
  expect(screen.getByLabelText("The same on every side").textContent).toBe("2 components the same on every sideevent_emitter · data_recorder");
  // The drawing gives way to the table; the picture of the sides stays.
  expect(screen.queryByLabelText("The components of train and attn, in words")).toBeNull();
  expect(screen.getByRole("group", { name: "The sides, each joined to those it differs least from" })).toBeTruthy();
});

const DIFFERENCE = "--- configs/train.yaml\n+++ configs/attn.yaml\n@@ -1,2 +1,2 @@\n checkpointer:\n-  every_n_steps: 500\n+  every_n_steps: 100\n";

test("the text of the two files drawn is compared when its section is opened: the baseline's to the other's", async () => {
  const { sent } = renderFiles(2, componentsAnswer(2), (url, asked) => (url.pathname === "/api/v1/comparisons/text-difference"
    ? json({ warnings: [], ...(asked.body as { left: string; right: string }), same: false, difference: DIFFERENCE, problems: [] }) : undefined));
  const text = within(await screen.findByRole("group", { name: "The text of configs/train.yaml and configs/attn.yaml" }));
  const asked = () => sent.filter((each) => each.url.pathname === "/api/v1/comparisons/text-difference").map((each) => each.body);
  // Folded: nothing is asked.
  expect(text.getByRole("button", { name: /Text/ }).getAttribute("aria-expanded")).toBe("false");
  expect(asked()).toEqual([]);

  fireEvent.click(text.getByRole("button", { name: /Text/ }));
  const difference = await text.findByLabelText("How the text of configs/attn.yaml differs from that of configs/train.yaml");
  expect(asked()).toEqual([{ left: "file:configs/train.yaml", right: "file:configs/attn.yaml" }]);
  expect(within(difference).getByText("- every_n_steps: 500", { normalizer: (line) => line.replace(/\s+/g, " ") }).getAttribute("data-line")).toBe("removed");
  expect(within(difference).getByText("+ every_n_steps: 100", { normalizer: (line) => line.replace(/\s+/g, " ") }).getAttribute("data-line")).toBe("added");
});

test("the text section says the same text, or quietly what could not be read; a side read from a run has none", async () => {
  const answers = [
    { same: true, difference: "", problems: [] },
    { same: false, difference: "", problems: ["configs/attn.yaml is not in this checkout"] },
  ];
  for (const answer of answers) {
    renderFiles(2, componentsAnswer(2), (url, asked) => (url.pathname === "/api/v1/comparisons/text-difference"
      ? json({ warnings: [], ...(asked.body as object), ...answer }) : undefined));
    const text = within(await screen.findByRole("group", { name: "The text of configs/train.yaml and configs/attn.yaml" }));
    fireEvent.click(text.getByRole("button", { name: /Text/ }));
    if (answer.same) expect(await text.findByText("the same text")).toBeTruthy();
    else expect(within(await text.findByRole("list", { name: "Notes on the text" })).getByText(answer.problems[0]!)).toBeTruthy();
    cleanup();
  }

  renderFiles(2, { ...componentsAnswer(2), read_from: ["file:configs/train.yaml", "experiment:20261226-attn/c0/000"] });
  await words();
  expect(screen.queryByRole("button", { name: /Text/ })).toBeNull();
});
