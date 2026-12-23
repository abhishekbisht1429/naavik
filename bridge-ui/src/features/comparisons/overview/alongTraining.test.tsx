import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { type AlongLine, AlongTraining, drawnAlong } from "./AlongTraining";

afterEach(cleanup);

const value = (mean: number) => ({ mean, std: null, n: 1 });
const line = (name: string, ...iterations: number[]): AlongLine => ({
  name, points: iterations.map((iteration, at) => ({ iteration, value: value(0.3 + at / 10) })),
});

function shown(lines: AlongLine[]) {
  return render(<MantineProvider><AlongTraining lines={lines} quantity="acc" label="acc of A1 along training" heading="acc at its checkpoints" detail="probes.yaml" /></MantineProvider>);
}

test("values at two checkpoints or more are a figure along training, said what of", () => {
  shown([line("depth 12", 10000, 20000), line("depth 6", 10000)]);
  expect(screen.getByRole("figure", { name: "acc of A1 along training" })).toBeTruthy();
  expect(screen.getByLabelText("acc at its checkpoints").textContent).toMatch(/^acc at its checkpoints \(probes\.yaml\)/);
});

test("one checkpoint is no chart: nothing is drawn, its caption neither", () => {
  shown([line("depth 12", 20000), line("depth 6", 20000)]);
  expect(screen.queryByRole("figure")).toBeNull();
  expect(screen.queryByText(/at its checkpoints/)).toBeNull();
  expect(drawnAlong([line("depth 12", 20000)])).toBe(false);
  expect(drawnAlong([line("depth 12", 10000), line("depth 6", 20000)])).toBe(true);       // two checkpoints between them
  expect(drawnAlong([])).toBe(false);
});
