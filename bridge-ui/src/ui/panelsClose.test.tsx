/** A panel (a popover, a menu) closes on a press anywhere outside it, also on what keeps its presses to itself, as a
 * graph's canvas does (its pan and drag stop them): with the app's theme. */

import { Button, MantineProvider, Menu, Popover } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { afterEach, expect, test } from "vitest";

import { THEME } from "./theme";

afterEach(cleanup);

/** A surface that keeps its presses to itself, as d3's zoom and drag do. */
function Canvas() {
  const element = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const keep = (event: Event) => event.stopImmediatePropagation();
    const at = element.current!;
    for (const type of ["mousedown", "touchstart", "pointerdown"]) at.addEventListener(type, keep);
    return () => { for (const type of ["mousedown", "touchstart", "pointerdown"]) at.removeEventListener(type, keep); };
  }, []);
  return <div ref={element} role="img" aria-label="Graph" style={{ width: 200, height: 200 }} />;
}

function withTheme(panel: React.ReactNode) {
  render(<MantineProvider theme={THEME}><Canvas />{panel}</MantineProvider>);
}

test("a popover opened closes on a press on a surface that keeps its presses", async () => {
  withTheme(
    <Popover>
      <Popover.Target><Button>View</Button></Popover.Target>
      <Popover.Dropdown><span>The view's choices</span></Popover.Dropdown>
    </Popover>,
  );
  fireEvent.click(screen.getByRole("button", { name: "View" }));
  expect(await screen.findByText("The view's choices")).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("img", { name: "Graph" }));
  await waitFor(() => expect(screen.queryByText("The view's choices")).toBeNull());
});

test("a menu opened closes the same way, and a press inside a popover leaves it open", async () => {
  withTheme(
    <>
      <Menu>
        <Menu.Target><Button>Kinds</Button></Menu.Target>
        <Menu.Dropdown><Menu.Item>Sessions</Menu.Item></Menu.Dropdown>
      </Menu>
      <Popover>
        <Popover.Target><Button>Forces</Button></Popover.Target>
        <Popover.Dropdown><span>Repel</span></Popover.Dropdown>
      </Popover>
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Kinds" }));
  expect(await screen.findByRole("menuitem", { name: "Sessions" })).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("img", { name: "Graph" }));
  await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Sessions" })).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Forces" }));
  fireEvent.mouseDown(await screen.findByText("Repel"));
  expect(screen.getByText("Repel")).toBeTruthy();
});
