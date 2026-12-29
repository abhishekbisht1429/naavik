import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { Fold } from "./Fold";

afterEach(cleanup);

function show(openFor: string | null = null, keptBy = "page") {
  return render(
    <MantineProvider>
      <Fold title="Run details" holds={["setup steps", "usage"]} keptBy={keptBy} openFor={openFor}>
        <p>what it holds</p>
      </Fold>
    </MantineProvider>,
  );
}

const line = () => screen.getByRole("button", { name: "Run details" });
const held = () => screen.queryByText("what it holds");

test("a fold is closed at first: its line says what it holds, and opens and closes it", () => {
  show();
  expect(line().getAttribute("aria-expanded")).toBe("false");
  expect(line().textContent).toContain("setup steps · usage");
  expect(held()).toBeNull();

  fireEvent.click(line());
  expect(line().getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("region", { name: "Run details" }).contains(held())).toBe(true);

  fireEvent.click(line());
  expect(held()).toBeNull();
});

test("opened, it is remembered open: on a page of its kind shown later, not on another kind's", () => {
  show();
  fireEvent.click(line());
  cleanup();

  show();
  expect(held()).toBeTruthy();
  cleanup();
  show(null, "another page");
  expect(held()).toBeNull();
  cleanup();

  // Closed again, it is remembered closed.
  show();
  fireEvent.click(line());
  cleanup();
  show();
  expect(held()).toBeNull();
});

test("it opens by itself for what needs attention in it, saying what; that is not remembered", () => {
  show("a setup step failed");
  expect(held()).toBeTruthy();
  expect(line().textContent).toContain("a setup step failed");
  cleanup();

  show();
  expect(held()).toBeNull();
});

test("closed against what it opened for, it stays closed until something else needs attention", () => {
  const { rerender } = show("a setup step failed");
  fireEvent.click(line());
  expect(held()).toBeNull();
  expect(line().textContent).toContain("a setup step failed");             // still said on its line

  const again = (openFor: string | null) => rerender(
    <MantineProvider>
      <Fold title="Run details" holds={["setup steps", "usage"]} keptBy="page" openFor={openFor}><p>what it holds</p></Fold>
    </MantineProvider>,
  );
  again("a setup step failed");
  expect(held()).toBeNull();
  again("its launch reports a problem");
  expect(held()).toBeTruthy();
  // Nothing needing attention any more, and never opened by hand: closed.
  again(null);
  expect(held()).toBeNull();
});
