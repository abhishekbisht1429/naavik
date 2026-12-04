import { MantineProvider } from "@mantine/core";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

const screen = vi.hoisted(() => ({ text: "" }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = {};
    loadAddon() {}
    open() {}
    reset() { screen.text = ""; }
    write(chunk: string) { screen.text += chunk; }
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

import { Terminal } from "./Terminal";

afterEach(() => {
  cleanup();
  screen.text = "";
});

test("a restarted output stream replaces retained terminal text before replay", () => {
  const view = render(<MantineProvider><Terminal output={{ generation: 0, first: 0, chunks: ["the log\n"] }} /></MantineProvider>);
  expect(screen.text).toBe("the log\n");

  view.rerender(<MantineProvider><Terminal output={{ generation: 0, first: 0, chunks: [] }} /></MantineProvider>);
  expect(screen.text).toBe("");

  view.rerender(<MantineProvider><Terminal output={{ generation: 0, first: 0, chunks: ["the log\n", "new output\n"] }} /></MantineProvider>);
  expect(screen.text).toBe("the log\nnew output\n");
});
