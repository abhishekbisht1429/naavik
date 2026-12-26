/** What heads a zoomed drawing is pinned to its top (`SvgZoom.pinned`, `pin`): over its place across the drawing as
 * it is shown, never moved down, never larger. */

import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { pinnedTransform, useSvgZoom, ZoomButtons } from "./svgZoom";

test("what is pinned stays over its place across the drawing, and moves neither down nor larger", () => {
  // The whole drawing: where it is drawn.
  expect(pinnedTransform({ k: 1, x: 0 }, 120)).toBe("translate(0,0)");
  // Twice as large, its corner 50 to the left: what was at 120 is shown at 190, so it moves 70 across, 0 down.
  expect(pinnedTransform({ k: 2, x: -50 }, 120)).toBe("translate(70,0)");
  // Moved across alone: it moves as far.
  expect(pinnedTransform({ k: 1, x: -30 }, 120)).toBe("translate(-30,0)");
});

function Drawing() {
  const zoom = useSvgZoom(400, 300);
  return (
    <div style={{ position: "relative" }}>
      <svg ref={zoom.ref} width={400} height={300} role="img" aria-label="A drawing">
        <g transform={zoom.transform} ref={zoom.group} data-testid="zoomed"><circle cx={100} cy={200} r={4} /></g>
        <g ref={zoom.pinned} data-testid="pinned">
          <g {...zoom.pin(100)} data-testid="heading"><text x={100} y={20}>lr</text></g>
        </g>
      </svg>
      <ZoomButtons zoom={zoom} label="the drawing" style={{ top: 0, left: 0 }} />
    </div>
  );
}

test("zoomed in, the heading is outside what zooms and keeps its row, over its column where that is now", () => {
  render(<MantineProvider><Drawing /></MantineProvider>);
  const heading = screen.getByTestId("heading");
  expect(screen.getByTestId("zoomed").contains(heading)).toBe(false);
  expect(heading.getAttribute("transform")).toBe("translate(0,0)");

  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));

  // Zoomed 1.5 times about the middle (200, 150): the corner is at (-100, -75), so 100 across is shown at 50.
  expect(screen.getByTestId("zoomed").getAttribute("transform")).toBe("translate(-100,-75) scale(1.5)");
  expect(heading.getAttribute("transform")).toBe("translate(-50,0)");
});
