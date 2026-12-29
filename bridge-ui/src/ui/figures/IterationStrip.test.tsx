import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { IterationStrip } from ".";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const RECORDED = [0, 100, 200, 1000];

function Sliding({ iterations, live = false }: { iterations: number[]; live?: boolean }) {
  const [chosen, setChosen] = useState<number | null>(null);
  return <MantineProvider><IterationStrip label="fit" iterations={iterations} chosen={chosen} live={live} onChange={setChosen} /></MantineProvider>;
}

const slider = () => screen.getByRole("slider", { name: "Iteration of fit" });
const shown = () => slider().getAttribute("aria-valuetext");

test("keys and buttons step from one recorded iteration to the next, and stop at the ends", () => {
  render(<Sliding iterations={RECORDED} />);
  expect(shown()).toBe("iteration 1000, 4 of 4");
  expect(screen.getByText("Iteration 1000 (newest) · 4 of 4")).toBeTruthy();
  fireEvent.keyDown(slider(), { key: "ArrowLeft" });
  expect(shown()).toBe("iteration 200, 3 of 4");
  fireEvent.click(screen.getByRole("button", { name: "Show the one before" }));
  expect(shown()).toBe("iteration 100, 2 of 4");
  fireEvent.keyDown(slider(), { key: "Home" });
  fireEvent.keyDown(slider(), { key: "ArrowLeft" });
  expect(shown()).toBe("iteration 0, 1 of 4");
  fireEvent.click(screen.getByRole("button", { name: "Show the next one" }));
  expect(shown()).toBe("iteration 100, 2 of 4");
  fireEvent.keyDown(slider(), { key: "End" });
  expect(shown()).toBe("iteration 1000, 4 of 4");
});

test("pressed or dragged, it goes to the recorded iteration nearest by iteration, not by order", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 20));
  render(<Sliding iterations={RECORDED} />);
  const press = (clientX: number) => fireEvent(slider(), new MouseEvent("pointerdown", { bubbles: true, clientX, buttons: 1 }));
  for (const [at, iteration] of [[140, 100], [160, 200], [590, 200], [610, 1000], [-50, 0]] as const) {
    press(at);
    expect(shown()).toContain(`iteration ${iteration},`);
  }
  fireEvent(slider(), new MouseEvent("pointermove", { bubbles: true, clientX: 210, buttons: 1 }));
  expect(shown()).toContain("iteration 200,");
  fireEvent(slider(), new MouseEvent("pointermove", { bubbles: true, clientX: 900 }));       // not pressed: only passing over
  expect(shown()).toContain("iteration 200,");
});

test("the newest is followed as more arrive, until another is chosen and again when asked for", () => {
  const { rerender } = render(<Sliding iterations={[1, 2]} live />);
  rerender(<Sliding iterations={[1, 2, 3]} live />);
  expect(shown()).toBe("iteration 3, 3 of 3");
  fireEvent.keyDown(slider(), { key: "ArrowLeft" });
  rerender(<Sliding iterations={[1, 2, 3, 4]} live />);
  expect(shown()).toBe("iteration 2, 2 of 4");
  fireEvent.click(screen.getByRole("button", { name: "Follow latest" }));
  expect(shown()).toBe("iteration 4, 4 of 4");
});

test("one recorded iteration is said, with nothing to slide; an ended run has no latest to follow", () => {
  render(<Sliding iterations={[7]} />);
  expect(screen.getByText("Iteration 7 · 1 of 1")).toBeTruthy();
  expect(screen.queryByRole("slider")).toBeNull();
  expect(screen.queryByRole("button", { name: "Follow latest" })).toBeNull();
});
