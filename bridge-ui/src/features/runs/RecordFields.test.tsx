import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { RecordFields } from "./RecordFields";

afterEach(cleanup);

test("the same record can be read as fields and copied as JSON", () => {
  const record = { run_id: "run-123", launch: { command: ["naavik", "run"] }, extra_field: null };
  render(<MantineProvider><RecordFields record={record} /></MantineProvider>);
  expect(screen.getByRole("tab", { name: "Structured", selected: true })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Run" })).getByText("run-123")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Other fields" })).getByText("null")).toBeTruthy();
  fireEvent.click(screen.getByText("1 field", { selector: "summary" }));
  fireEvent.click(screen.getByText("2 items", { selector: "summary" }));
  expect(screen.getByText("naavik")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Raw JSON" }));
  expect(screen.getByRole("button", { name: "Copy JSON" })).toBeTruthy();
  expect(screen.getByText((_, element) => element?.tagName === "PRE" &&
    element.textContent === JSON.stringify(record, null, 2))).toBeTruthy();
});
