/** A bar between two panes: it sets the width of the pane it sizes, by the arrow keys (or a drag), within its
 * bounds; double-clicked, it puts the width back. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";

import { SplitHandle } from "./SplitHandle";

afterEach(cleanup);

function Panes({ edge }: { edge: "start" | "end" }) {
  const [width, setWidth] = useState<number | null>(null);
  const value = width ?? 400;
  return (
    <MantineProvider env="test">
      <SplitHandle label="Width of the panel" value={value} min={300} max={432} edge={edge} onChange={setWidth} onReset={() => setWidth(null)} />
      <output aria-label="width">{value}</output>
    </MantineProvider>
  );
}

test("a handle at a pane's start widens it as it moves left, within its bounds, and is put back on a double-click", () => {
  render(<Panes edge="start" />);
  const handle = screen.getByRole("separator", { name: "Width of the panel" });
  const width = () => screen.getByLabelText("width").textContent;

  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(width()).toBe("416");
  fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
  expect(width()).toBe("432");                                        // no wider than its bound
  fireEvent.doubleClick(handle);
  expect(width()).toBe("400");
});

test("a handle at a pane's end widens it as it moves right", () => {
  render(<Panes edge="end" />);
  fireEvent.keyDown(screen.getByRole("separator", { name: "Width of the panel" }), { key: "ArrowRight" });
  expect(screen.getByLabelText("width").textContent).toBe("416");
});
