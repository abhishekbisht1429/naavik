/** A panel (a popover, a menu) closes on a press anywhere outside it, also on what keeps its presses to itself, as a
 * graph's canvas does (its pan and drag stop them): with the app's theme. */

import { Button, MantineProvider, Menu, Modal, Popover } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import { afterEach, expect, test } from "vitest";

import { useOpenedFrom } from "./openedFrom";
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

/** A button that opens a box (a dialog), as an action in a popover does. */
function OpensBox() {
  const [open, setOpen] = useState(false);
  const opened = useOpenedFrom();
  return (
    <>
      {opened.marker}
      <Button onClick={() => setOpen(true)}>Fetch</Button>
      <Modal opened={open} onClose={() => setOpen(false)} title="Its plan" {...opened.box}><span>What it would do</span></Modal>
    </>
  );
}

test("a box opened from a popover is at its level, and a press in the box leaves the popover and the box open", async () => {
  withTheme(
    <Popover>
      <Popover.Target><Button>Launches</Button></Popover.Target>
      <Popover.Dropdown><span>Not here</span><OpensBox /></Popover.Dropdown>
    </Popover>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Launches" }));
  fireEvent.click(await screen.findByRole("button", { name: "Fetch" }));
  const box = await screen.findByRole("dialog", { name: "Its plan" });
  // Opened later at the popover's own level: drawn over it.
  const popover = screen.getByText("Not here").closest<HTMLElement>(".mantine-Popover-dropdown")!;
  expect(box.closest<HTMLElement>(".mantine-Modal-root")!.style.getPropertyValue("--mb-z-index")).toBe(popover.style.zIndex);
  expect(popover.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  fireEvent.mouseDown(screen.getByText("What it would do"));
  await new Promise((resolve) => setTimeout(resolve, 300));          // a popover closed is gone by then
  expect(screen.getByText("Not here")).toBeTruthy();
  expect(screen.getByText("What it would do")).toBeTruthy();

  // A press anywhere else still closes the popover, and the box it holds with it.
  fireEvent.mouseDown(screen.getByRole("img", { name: "Graph" }));
  await waitFor(() => expect(screen.queryByText("Not here")).toBeNull());
  await waitFor(() => expect(screen.queryByText("What it would do")).toBeNull());
});
