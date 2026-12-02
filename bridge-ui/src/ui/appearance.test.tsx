import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { AppearanceMenu } from "./appearance";

const show = () => render(
  <MantineProvider defaultColorScheme="auto" env="test">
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

test("nothing chosen: the system's, without neon", () => {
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
