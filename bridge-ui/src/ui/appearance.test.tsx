import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { AppearanceMenu, appearanceManager } from "./appearance";

const show = () => render(
  <MantineProvider colorSchemeManager={appearanceManager()} env="test">
    <AppearanceMenu />
  </MantineProvider>,
);
const root = document.documentElement;

async function choose(label: string) {
  fireEvent.click(screen.getByRole("button", { name: "Theme" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: label }));
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  root.removeAttribute("data-neon");
});

test("nothing chosen: Neon", () => {
  show();
  expect(root.hasAttribute("data-neon")).toBe(true);
});

test("System, once chosen, is kept: no neon", async () => {
  show();
  await choose("System");
  await waitFor(() => expect(root.hasAttribute("data-neon")).toBe(false));
  cleanup();
  show();
  expect(root.hasAttribute("data-neon")).toBe(false);
});

test("Neon is a dark page of its own, kept for the next visit", async () => {
  show();
  await choose("Neon");
  await waitFor(() => expect(root.hasAttribute("data-neon")).toBe(true));
  expect(root.getAttribute("data-mantine-color-scheme")).toBe("dark");

  cleanup();
  root.removeAttribute("data-neon");
  show();
  expect(root.hasAttribute("data-neon")).toBe(true);
  expect(root.getAttribute("data-mantine-color-scheme")).toBe("dark");
});

test.each([["Light", "light"], ["Dark", "dark"]])("%s after Neon leaves no neon", async (label, scheme) => {
  show();
  await choose("Neon");
  await waitFor(() => expect(root.hasAttribute("data-neon")).toBe(true));
  await choose(label);
  await waitFor(() => expect(root.hasAttribute("data-neon")).toBe(false));
  expect(root.getAttribute("data-mantine-color-scheme")).toBe(scheme);
});

test("a theme chosen in another tab is followed, and never written back", async () => {
  show();
  for (const [theme, scheme, neon] of [["light", "light", false], ["neon", "dark", true], ["dark", "dark", false]] as const) {
    localStorage.setItem("naavik-theme", theme);
    const spy = vi.spyOn(Storage.prototype, "setItem");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "naavik-theme", newValue: theme, storageArea: localStorage }));
    });
    await waitFor(() => expect(root.getAttribute("data-mantine-color-scheme")).toBe(scheme));
    expect(root.hasAttribute("data-neon")).toBe(neon);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
});

test("automatic Neon keeps its choice and changes at a browser local boundary", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    vi.setSystemTime(new Date(2026, 11, 4, 16, 59, 59));
    localStorage.setItem("naavik-theme", "neon-auto");
    show();
    expect(root.getAttribute("data-mantine-color-scheme")).toBe("dark");
    expect(root.dataset.neonPeriod).toBe("day");

    act(() => vi.advanceTimersByTime(1_000));
    expect(root.dataset.neonPeriod).toBe("evening");
    expect(localStorage.getItem("naavik-theme")).toBe("neon-auto");

    await choose("Neon");
    expect(root.hasAttribute("data-neon")).toBe(true);
    expect(root.dataset.neonPeriod).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
