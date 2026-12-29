import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { useSvgZoom, ZoomButtons } from "./svgZoom";

afterEach(cleanup);

function Zoomed({ free = false }: { free?: boolean }) {
  const zoom = useSvgZoom(400, 300, 6, { free });
  return (
    <>
      <svg ref={zoom.ref} width={400} height={300} role="img" aria-label="A drawing">
        <g ref={zoom.group} transform={zoom.transform} aria-label="What zooms" />
      </svg>
      <ZoomButtons zoom={zoom} label="the drawing" style={{ top: 0, right: 0 }} />
    </>
  );
}

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

test("a zoom with the wheel moves the drawing at once, as well after a button's zoom or a fit as before", async () => {
  render(<MantineProvider env="test"><Zoomed /></MantineProvider>);
  const drawing = screen.getByRole("img", { name: "A drawing" });
  const moved = () => screen.getByLabelText("What zooms").getAttribute("transform");

  for (const before of ["nothing", "a button", "a fit"]) {
    if (before === "a button") fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    if (before === "a fit") fireEvent.click(screen.getByRole("button", { name: "Fit the whole" }));
    await frame();
    const from = moved();

    fireEvent.wheel(drawing, { deltaY: -40, ctrlKey: true });
    await frame();

    // Moved by the step itself, not only once the zoom has settled.
    expect(moved()).not.toBe(from);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fit the whole" }).hasAttribute("disabled")).toBe(false));
  }
});

test("a drag moves a drawing shown whole only where it is free to, and fit brings it back", async () => {
  const dragged = async (free: boolean) => {
    render(<MantineProvider env="test"><Zoomed free={free} /></MantineProvider>);
    const drawing = screen.getByRole("img", { name: "A drawing" });
    fireEvent.pointerDown(drawing, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(drawing, { pointerId: 1, clientX: 140, clientY: 120 });
    fireEvent.pointerUp(drawing, { pointerId: 1 });
    await frame();
    return screen.getByLabelText("What zooms").getAttribute("transform");
  };
  expect(await dragged(false)).toBe("translate(0,0) scale(1)");
  cleanup();
  expect(await dragged(true)).toBe("translate(40,20) scale(1)");
  await waitFor(() => expect(screen.getByRole("button", { name: "Fit the whole" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Fit the whole" }));
  expect(screen.getByLabelText("What zooms").getAttribute("transform")).toBe("translate(0,0) scale(1)");
});
