import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { StateBadge, stateLabel, stateTone } from "./StateBadge";

afterEach(cleanup);

test("a launch partly failed reads so, in the red of a failure", () => {
  expect([stateLabel("partly_failed"), stateTone("partly_failed")]).toEqual(["partly failed", "red"]);
  expect(stateTone("partly_failed")).toBe(stateTone("failed"));
  render(<MantineProvider><StateBadge state="partly_failed" /></MantineProvider>);
  expect(screen.getByText("partly failed")).toBeTruthy();
});
