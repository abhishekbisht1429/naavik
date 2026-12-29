import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { FormattedLog } from "./FormattedLog";
import { runGroups, setupGroups } from "./groups";
import { colorTerminal } from "./Log";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const marker = (phase: string, message: string) => `[hpc ${phase} 2026-12-04T10:22:05Z] ${message}\n`;
const shown = (label: string) => [...screen.getByRole("region", { name: label }).querySelectorAll(".formatted-log-row")].map((row) => row.textContent);

test("a setup log keeps its order, each step under its title with its outcome, folded by the reader as output arrives", () => {
  const setup = "a partial line from the tail\n" +
    marker("setup", "creating the conda environment at /tmp/test") + "solving the environment\n" +
    marker("setup", "installing the pinned requirements from requirements.txt (this can take several minutes)") +
    "Collecting torch\n" + marker("setup", "FAILED: pip install failed (exit 1)");
  const view = (text: string) => <MantineProvider><FormattedLog label="Setup output" groups={setupGroups(text, 0)} /></MantineProvider>;
  const rendered = render(view(setup));
  const titles = () => screen.getAllByRole("button", { expanded: true }).map((button) => button.textContent);
  expect(titles()).toEqual(["Create environmentCompleted", "Install dependenciesFAILED: pip install failed (exit 1)"]);
  expect(shown("Setup output")[0]).toBe("a partial line from the tail");
  expect(shown("Setup output")).toContain("solving the environment");
  fireEvent.click(screen.getByRole("button", { name: /^Create environment/ }));
  expect(shown("Setup output")).not.toContain("solving the environment");

  rendered.rerender(view(setup + marker("prepare", "running: python fetch.py") + "fetching\n"));
  expect(screen.getByRole("button", { name: /^Create environment/, expanded: false })).toBeTruthy();
  expect(shown("Setup output")).toContain("python fetch.py");
  expect(screen.getByRole("button", { name: "1 error" })).toBeTruthy();               // the step that failed, once
});

const FAILURE = "Traceback (most recent call last):\n  File \"a.py\", line 1\nValueError: no\n";

test("a run's errors and warnings are counted, and each count goes to the next one, then round again", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  const steps = (from: number) => Array.from({ length: 1000 }, (_, at) => `step ${from + at}\n`).join("");
  render(<MantineProvider><FormattedLog label="Run output" groups={runGroups(`${steps(0)}${FAILURE}${steps(1000)}ERROR: disk full\nWARNING: slow\n${steps(2000)}`, 0)} /></MantineProvider>);
  const log = screen.getByRole("region", { name: "Run output" });
  expect(screen.getByRole("button", { name: "1 warning" })).toBeTruthy();
  const next = () => {
    fireEvent.click(screen.getByRole("button", { name: "2 errors" }));
    fireEvent.scroll(log);                                                             // (jsdom says nothing when code scrolls)
  };
  const marked = () => log.querySelector("[data-jumped-to]")?.textContent;
  log.scrollTop = 0;
  fireEvent.scroll(log);
  next();
  await waitFor(() => expect(marked()).toBe("ValueError: no3 lines"));
  next();
  await waitFor(() => expect(marked()).toBe("ERROR: disk full"));
  next();
  await waitFor(() => expect(marked()).toBe("ValueError: no3 lines"));
  expect(shown("Run output").length).toBeLessThan(60);                                 // of three thousand: those in view

  fireEvent.click(within(log).getByRole("button", { name: /^ValueError: no/ }));
  expect(shown("Run output")).toContain("Traceback (most recent call last):");
});

test("a line longer than the view is wide goes on in the next row, none of it lost", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(20 + 42 * 8);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 20));        // 8 px a character
  const line = "word ".repeat(20).trim();
  render(<MantineProvider><FormattedLog label="Run output" groups={runGroups(`${line}\nshort\n`, 0)} /></MantineProvider>);
  expect(shown("Run output")).toEqual([line.slice(0, 40), line.slice(40, 80), line.slice(80), "short"]);
});

test("terminal highlighting handles a split line and preserves the program's own control codes", () => {
  const style = { start: true, tinted: false, programControls: false };
  expect(colorTerminal("ERROR: a partial", style)).toBe("\x1b[91mERROR: a partial");
  expect(colorTerminal(" line\nordinary output\n", style)).toBe(" line\x1b[39m\nordinary output\n");
  const program = "\x1b[35mown color\nERROR: still program-colored\n\x1b[0m";
  expect(colorTerminal(program, style)).toBe(program);
});
