import { MantineProvider, Menu } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";

import { SlideIn, TabStrip, useSlideFrom } from "./TabStrip";

afterEach(cleanup);

/** Three tabs as a caller keeps them: selecting, closing, and a right-click menu that closes the others. */
function Strip() {
  const [tabs, setTabs] = useState(["a", "b", "c"]);
  const [active, setActive] = useState("a");
  const from = useSlideFrom(tabs, active);
  return (
    <MantineProvider>
      <TabStrip label="Things" active={active} onSelect={setActive}
        onClose={(id) => setTabs((now) => now.filter((each) => each !== id))}
        tabs={tabs.map((id) => ({ id, title: `Tab ${id}`, closable: id !== "a" }))}
        menu={(id) => <Menu.Item onClick={() => setTabs([id])}>Keep only this</Menu.Item>}
        actions={<button type="button">More</button>} />
      <SlideIn key={active} from={from}><span>content of {active}</span></SlideIn>
    </MantineProvider>
  );
}

const titles = () => within(screen.getByRole("tablist", { name: "Things" })).getAllByRole("tab").map((each) => each.textContent);
const slide = () => screen.getByText(/^content of/).parentElement!.getAttribute("data-from");

test("a tab is selected by a click; the content of a tab chosen slides in from its side, not the first time", () => {
  render(<Strip />);
  expect(screen.getByRole("tab", { name: "Tab a" }).getAttribute("aria-selected")).toBe("true");
  expect(slide()).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Tab c" }));
  expect([screen.getByRole("tab", { name: "Tab c" }).getAttribute("aria-selected"), slide()]).toEqual(["true", "right"]);
  fireEvent.click(screen.getByRole("tab", { name: "Tab b" }));
  expect(slide()).toBe("left");
  expect(within(screen.getByRole("tablist", { name: "Things" })).getByRole("button", { name: "More" })).toBeTruthy();
});

test("a tab closes by its × or the middle button, only where it is closable; right-click opens its menu", async () => {
  render(<Strip />);
  expect(screen.queryByRole("button", { name: "Close Tab a" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close Tab b" }));
  expect(titles()).toEqual(["Tab a", "Tab c"]);
  fireEvent(screen.getByRole("tab", { name: "Tab a" }).parentElement!, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(titles()).toEqual(["Tab a", "Tab c"]);                                                  // not closable
  fireEvent(screen.getByRole("tab", { name: "Tab c" }).parentElement!, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(titles()).toEqual(["Tab a"]);
  fireEvent.contextMenu(screen.getByRole("tab", { name: "Tab a" }));
  expect(await screen.findByRole("menuitem", { name: "Keep only this" })).toBeTruthy();
});
