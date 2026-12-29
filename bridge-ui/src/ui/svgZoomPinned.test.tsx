/** What heads a zoomed drawing is pinned to its top (`SvgZoom.pinned`, `pin`): over its place across the drawing as
 * it is shown, never moved down, never larger. */

import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { heldAt, heldTransform, pinnedTransform, useSvgZoom, ZoomButtons } from "./svgZoom";

afterEach(cleanup);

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

/** A drawing 900 high shown 300 high, in the box that scrolls it. */
function TallDrawing() {
  const zoom = useSvgZoom(400, 900, 6, { height: 300 });
  return (
    <div style={{ position: "relative" }}>
      <div ref={zoom.scroller} data-testid="scroller" style={{ height: 300, overflowY: "auto" }}>
        <div data-testid="tall">
          <svg ref={zoom.ref} width={400} height={300} role="img" aria-label="A tall drawing">
            <g transform={zoom.transform} ref={zoom.group} data-testid="zoomed"><circle cx={100} cy={800} r={4} /></g>
          </svg>
        </div>
      </div>
      <ZoomButtons zoom={zoom} label="the drawing" style={{ top: 0, left: 0 }} />
    </div>
  );
}

test("a drawing taller than what shows it is scrolled down in its box: the bar and the zoom are one place", async () => {
  render(<MantineProvider><TallDrawing /></MantineProvider>);
  const scroller = screen.getByTestId("scroller");
  const zoomed = screen.getByTestId("zoomed");
  // As tall inside as the drawing is: 900 at its own size.
  expect(screen.getByTestId("tall").style.height).toBe("900px");

  // Scrolled by its bar: the drawing is shown as far down, no larger.
  scroller.scrollTop = 250;
  fireEvent.scroll(scroller);
  await waitFor(() => expect(zoomed.getAttribute("transform")).toBe("translate(0,-250) scale(1)"));

  // Zoomed in: it is taller inside by as much, and scrolled to where the drawing is shown now.
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  await waitFor(() => expect(screen.getByTestId("tall").style.height).toBe("1350px"));
  const down = Number(/translate\([-\d.]+,(-[\d.]+)\)/.exec(zoomed.getAttribute("transform")!)![1]);
  expect(scroller.scrollTop).toBeCloseTo(-down, 0);

  // Never past its end: the last of it shown is the drawing's last.
  scroller.scrollTop = 5000;
  fireEvent.scroll(scroller);
  await waitFor(() => expect(zoomed.getAttribute("transform")).toBe("translate(-100,-1050) scale(1.5)"));
});

test("what is held beside a row is shown at its place across, as large as it is, at its row wherever that is now", () => {
  // Nothing moved: where it is drawn.
  expect(heldTransform({ k: 1, x: 0, y: 0 }, 600, 120, null)).toBe("translate(600,120) scale(1)");
  // Moved 200 across and 50 down: drawn 200 further in the moved drawing, so shown where it was; its row moves it.
  expect(heldTransform({ k: 1, x: -200, y: -50 }, 600, 120, null)).toBe("translate(800,120) scale(1)");
  // Twice as large: drawn at half the size, at the place that is shown 600 across.
  expect(heldTransform({ k: 2, x: -200, y: 0 }, 600, 120, null)).toBe("translate(400,120) scale(0.5)");
  // Held down the drawing too: at (600, 0) of what is shown.
  expect(heldTransform({ k: 2, x: -200, y: -100 }, 600, null, 0)).toBe("translate(400,50) scale(0.5)");
});

/** A drawing 1200 wide of which 500 is shown, its rows' scores held 520 across. */
function WideDrawing({ width = 500, from }: { width?: number; from?: "right" }) {
  const zoom = useSvgZoom(1200, 300, 6, { width, from });
  return (
    <div style={{ position: "relative" }}>
      <div ref={zoom.scroller} data-testid="scroller" style={{ overflowX: "auto" }}>
        <div data-testid="inside">
          <svg ref={zoom.ref} width={800} height={300} role="img" aria-label="A wide drawing">
            <g transform={zoom.transform} ref={zoom.group} data-testid="zoomed">
              <circle cx={1100} cy={100} r={4} />
              <g {...heldAt(520, 100)} data-testid="scores"><text x={0} y={4}>0.511</text></g>
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}

test("a drawing wider than what shows it scrolls sideways in its box, under what is held at its side", async () => {
  render(<MantineProvider><WideDrawing /></MantineProvider>);
  const scroller = screen.getByTestId("scroller");
  // 700 of it is not shown: that much is left to scroll.
  expect(screen.getByTestId("inside").style.width).toBe("1200px");

  scroller.scrollLeft = 300;
  fireEvent.scroll(scroller);
  await waitFor(() => expect(screen.getByTestId("zoomed").getAttribute("transform")).toBe("translate(-300,0) scale(1)"));
  // The scores stay 520 across what is shown: 820 across the drawing now.
  expect(screen.getByTestId("scores").getAttribute("transform")).toBe("translate(820,100) scale(1)");

  // Never past its end: its last 500 shown.
  scroller.scrollLeft = 5000;
  fireEvent.scroll(scroller);
  await waitFor(() => expect(screen.getByTestId("zoomed").getAttribute("transform")).toBe("translate(-700,0) scale(1)"));
});

test("a wide drawing may be shown from its right end: at first, as its box changes size, not once it was scrolled elsewhere", async () => {
  const shown = (width: number) => <MantineProvider><WideDrawing width={width} from="right" /></MantineProvider>;
  const at = () => screen.getByTestId("zoomed").getAttribute("transform");
  const { rerender } = render(shown(500));
  expect(at()).toBe("translate(-700,0) scale(1)");
  rerender(shown(600));
  await waitFor(() => expect(at()).toBe("translate(-600,0) scale(1)"));

  const scroller = screen.getByTestId("scroller");
  scroller.scrollLeft = 100;
  fireEvent.scroll(scroller);
  await waitFor(() => expect(at()).toBe("translate(-100,0) scale(1)"));
  rerender(shown(650));
  expect(at()).toBe("translate(-100,0) scale(1)");
});

/** A drawing 1000 high of which 300 is shown, under a pinned row 30 high. */
function LongDrawing() {
  const zoom = useSvgZoom(500, 1000, 6, { height: 300 });
  return (
    <div ref={zoom.scroller} data-testid="scroller">
      <div>
        <svg ref={zoom.ref} width={500} height={300} role="img" aria-label="A tall drawing"><g transform={zoom.transform} ref={zoom.group} data-testid="zoomed" /></svg>
      </div>
      <button type="button" onClick={() => zoom.reveal([[600, 634]], 30)}>far</button>
      <button type="button" onClick={() => zoom.reveal([[100, 134], [500, 534]], 30)}>either</button>
      <button type="button" onClick={() => zoom.reveal([[966, 1000]], 30)}>last</button>
      <button type="button" onClick={() => zoom.reveal([], 30)}>none</button>
    </div>
  );
}

test("a part of a tall drawing out of sight is brought into it, one in sight moves nothing", async () => {
  render(<MantineProvider><LongDrawing /></MantineProvider>);
  const at = () => screen.getByTestId("zoomed").getAttribute("transform");
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  press("either");
  press("none");
  expect(at()).toBe("translate(0,0) scale(1)");
  press("far");
  expect(at()).toBe("translate(0,-452) scale(1)");
  expect(screen.getByTestId("scroller").scrollTop).toBe(452);
  // The second of its parts is in sight already.
  press("either");
  expect(at()).toBe("translate(0,-452) scale(1)");
  // Never past the drawing's end.
  press("last");
  expect(at()).toBe("translate(0,-700) scale(1)");
});
