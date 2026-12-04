import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { colorTerminal, SetupLog, setupGroups } from "./Log";

afterEach(cleanup);

const marker = (phase: string, message: string) => `[hpc ${phase} 2026-12-04T10:22:05Z] ${message}\n`;

test("setup groups retain the source order, command outcome and user disclosure as output arrives", () => {
  const setup = "a partial line from the tail\n" +
    marker("setup", "creating the conda environment at /tmp/test") + "solving the environment\n" +
    marker("setup", "installing the pinned requirements from requirements.txt (this can take several minutes)") +
    "Collecting torch\n" + marker("setup", "FAILED: pip install failed (exit 1)");
  const view = (text: string) => <MantineProvider><SetupLog groups={setupGroups(text, 0)} /></MantineProvider>;
  const rendered = render(view(setup));
  const create = screen.getByText("Create environment", { selector: "summary" });
  const install = screen.getByText("Install dependencies", { selector: "summary" });
  expect(screen.getByText("a partial line from the tail").compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(create.compareDocumentPosition(install) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(install).getByText("FAILED: pip install failed (exit 1)")).toBeTruthy();
  fireEvent.click(create);
  expect(create.parentElement?.hasAttribute("open")).toBe(false);

  rendered.rerender(view(setup + marker("prepare", "running: python fetch.py") + "fetching\n"));
  expect(create.parentElement?.hasAttribute("open")).toBe(false);
  expect(screen.getByText("python fetch.py")).toBeTruthy();
});

test("terminal highlighting handles a split line and preserves the program's own control codes", () => {
  const style = { start: true, tinted: false, programControls: false };
  expect(colorTerminal("ERROR: a partial", style)).toBe("\x1b[91mERROR: a partial");
  expect(colorTerminal(" line\nordinary output\n", style)).toBe(" line\x1b[39m\nordinary output\n");
  const program = "\x1b[35mown color\nERROR: still program-colored\n\x1b[0m";
  expect(colorTerminal(program, style)).toBe(program);
});
