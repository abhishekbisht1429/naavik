import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { useSvgZoom, ZoomButtons } from "./svgZoom";

afterEach(cleanup);

function Zoomed() {
  const zoom = useSvgZoom(400, 300);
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
