import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { CheckpointChart, type CheckpointLine } from "./CheckpointChart";

afterEach(cleanup);

const along = (key: string, label: string, dashed = false): CheckpointLine => ({
  key, label, colour: "#f5b76b", dashed, points: [{ iteration: 10000, value: 0.3 }, { iteration: 20000, value: 0.35 }],
});

test("short names are written at their lines' ends; a long one sends every name, whole, under the chart", () => {
  render(<CheckpointChart lines={[along("a", "depth 12"), along("b", "depth 6", true)]} format={String} label="acc along training" />);
  const chart = within(screen.getByRole("img", { name: "acc along training" }));
  expect(chart.getByText("depth 12")).toBeTruthy();
  expect(screen.queryByLabelText("The lines of acc along training")).toBeNull();
  cleanup();

  const names = ["(Dec 21) depth 12 · v1", "(Dec 23) as written"];
  render(<CheckpointChart lines={names.map((name, index) => along(name, name, index > 0))} format={String} label="acc along training" />);
  expect(within(screen.getByRole("img", { name: "acc along training" })).queryByText(names[0]!)).toBeNull();
  const key = within(screen.getByLabelText("The lines of acc along training"));
  for (const name of names) expect(key.getByText(name)).toBeTruthy();
});
