import { MantineProvider, Modal } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { IconFileSettings, IconListDetails, IconTerminal2 } from "@tabler/icons-react";

import { type ToolWindow, ToolWindowFrame, useToolWindowContent } from "./ToolWindowFrame";

const WINDOWS: ToolWindow[] = [
  { id: "sessions", title: "Sessions", icon: IconFileSettings, corner: "left-top", render: () => <p>the sessions</p> },
  { id: "logs", title: "Logs", icon: IconTerminal2, corner: "right-top", contextual: true },
  { id: "runs", title: "Runs", icon: IconListDetails, corner: "left-bottom", render: () => <p>the runs</p> },
];

function Page({ logs }: { logs?: string }) {
  useToolWindowContent("logs", logs === undefined ? undefined : <pre>{logs}</pre>);
  return <p>the page</p>;
}

function Switcher() {
  const [logs, setLogs] = useState<string | undefined>(undefined);
  return (
    <>
      <Page logs={logs} />
      <button type="button" onClick={() => setLogs("hello")}>
        open an experiment
      </button>
      <button type="button" onClick={() => setLogs(undefined)}>
        leave it
      </button>
    </>
  );
}

function renderFrame() {
  return render(
    <MantineProvider>
      <ToolWindowFrame windows={WINDOWS} header={<header>top</header>}>
        <Switcher />
      </ToolWindowFrame>
    </MantineProvider>,
  );
}

const stripeButton = (title: string) => screen.getByRole("button", { name: title });

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("nothing is open at first, and a stripe shows only what can show something", () => {
  renderFrame();
  expect(screen.getByText("the page")).toBeTruthy();
  expect(screen.queryByRole("region")).toBeNull();
  expect(within(screen.getByRole("navigation", { name: "left tool windows" })).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
    "Sessions",
    "Runs",
  ]);
  expect(screen.queryByRole("button", { name: "Logs" })).toBeNull();
});

test("a window opens from its stripe and closes again, by its button, Hide, or Esc", () => {
  renderFrame();
  fireEvent.click(stripeButton("Sessions"));
  const sessions = screen.getByRole("region", { name: "Sessions" });
  expect(within(sessions).getByText("the sessions")).toBeTruthy();
  expect(stripeButton("Sessions").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(stripeButton("Sessions"));
  expect(screen.queryByRole("region", { name: "Sessions" })).toBeNull();
  fireEvent.click(stripeButton("Runs"));
  fireEvent.click(screen.getByRole("button", { name: "Hide Runs" }));
  expect(screen.queryByRole("region", { name: "Runs" })).toBeNull();
  fireEvent.click(stripeButton("Runs"));
  fireEvent.keyDown(within(screen.getByRole("region", { name: "Runs" })).getByText("the runs"), { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Runs" })).toBeNull();
});

test("a window a page gives something opens by itself, once, and goes with the page", () => {
  renderFrame();
  fireEvent.click(screen.getByRole("button", { name: "open an experiment" }));
  expect(within(screen.getByRole("region", { name: "Logs" })).getByText("hello")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "leave it" }));
  expect(screen.queryByRole("region", { name: "Logs" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Logs" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "open an experiment" }));
  fireEvent.click(stripeButton("Logs"));            // closed by the user ...
  fireEvent.click(screen.getByRole("button", { name: "leave it" }));
  fireEvent.click(screen.getByRole("button", { name: "open an experiment" }));
  expect(screen.queryByRole("region", { name: "Logs" })).toBeNull();      // ... stays closed
});

test("Alt and a window's number opens it", () => {
  renderFrame();
  act(() => void fireEvent.keyDown(document, { key: "3", altKey: true }));
  expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
  act(() => void fireEvent.keyDown(document, { key: "2", altKey: true }));      // Logs: nothing to show
  expect(screen.queryByRole("region", { name: "Logs" })).toBeNull();
  act(() => void fireEvent.keyDown(document, { key: "3", ctrlKey: true, altKey: true }));
  expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
});

test("a dialog opened from a window is alone: Escape in it and Alt with a number leave the window", () => {
  const withDialog: ToolWindow = { id: "asks", title: "Asks", icon: IconListDetails, corner: "left-top",
    render: () => <Modal opened onClose={() => {}} title="a dialog"><input aria-label="in the dialog" /></Modal> };
  render(
    <MantineProvider>
      <ToolWindowFrame windows={[withDialog]} header={null}>the page</ToolWindowFrame>
    </MantineProvider>,
  );
  fireEvent.click(stripeButton("Asks"));
  fireEvent.keyDown(screen.getByLabelText("in the dialog"), { key: "Escape" });
  fireEvent.keyDown(document, { key: "1", altKey: true });
  expect(screen.getByRole("region", { name: "Asks", hidden: true })).toBeTruthy();
});

test("a window moved to another corner stays there, as does what is open, in this browser", async () => {
  renderFrame();
  fireEvent.click(stripeButton("Runs"));
  fireEvent.click(screen.getByRole("button", { name: "Runs options" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Move to the top right" }));
  expect(within(screen.getByRole("navigation", { name: "right tool windows" })).getByRole("button", { name: "Runs" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
  cleanup();
  renderFrame();
  expect(screen.getByRole("region", { name: "Runs" })).toBeTruthy();
  expect(within(screen.getByRole("navigation", { name: "right tool windows" })).getByRole("button", { name: "Runs" })).toBeTruthy();
});

test("a tool window used outside a frame says so", () => {
  expect(() => render(<Page logs="x" />)).toThrow("outside the ToolWindowFrame");
});

test("two windows on a side split it, top above bottom; closing one leaves the other", () => {
  renderFrame();
  fireEvent.click(stripeButton("Runs"));
  expect(screen.queryByRole("separator", { name: "Resize the left windows" })).toBeNull();
  fireEvent.click(stripeButton("Sessions"));
  expect(screen.getAllByRole("region").map((box) => box.getAttribute("aria-label"))).toEqual(["Sessions", "Runs"]);
  expect(screen.getByRole("separator", { name: "Resize the left windows" })).toBeTruthy();
  fireEvent.click(stripeButton("Sessions"));
  expect(screen.getAllByRole("region").map((box) => box.getAttribute("aria-label"))).toEqual(["Runs"]);
});
