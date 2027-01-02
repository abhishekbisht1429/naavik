/** The settings an imported component was saved with: the deprecated ones marked, those it was saved without only told of. */

import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import type { Schema } from "../configs/session";
import { ImportedConfig } from "./ImportedConfig";

afterEach(cleanup);

const old = { deprecated: true, "x-naavik-deprecation": "use call_every" } satisfies Schema;
const schema: Schema = { type: "object", properties: {
  call_every: { type: "integer", default: 10 }, log_every: { type: "integer", default: 1, ...old }, section: { type: "object" } } };
const show = (config: Record<string, unknown>, deprecations?: string[]) =>
  render(<MantineProvider><ImportedConfig config={config} schema={schema} deprecations={deprecations} /></MantineProvider>);
const row = (key: string) => within(screen.getByRole("table", { name: "Config from the checkpoint" }))
  .getAllByRole("row").find((item) => within(item).queryByText(key));

test("a deprecated setting it was saved with is marked, with what to do instead", () => {
  const said = ["log_every is deprecated: use call_every", "section.every is deprecated: use call_every"];
  show({ log_every: 2, section: { every: 3 } }, said);
  const block = within(screen.getByRole("group", { name: "Deprecated settings it was saved with" }));
  for (const line of said) expect(block.getByText(line)).toBeTruthy();
  expect(block.getByText(/They still work/)).toBeTruthy();
  expect(within(row("log_every")!).getByText("deprecated")).toBeTruthy();
  expect(screen.getAllByText("deprecated")).toHaveLength(1);
  expect(screen.queryByText(/not used here/)).toBeNull();
});

test("one it was saved without is no default of it: only the folded line tells of it", () => {
  show({ section: {} });
  expect(row("call_every")).toBeTruthy();
  expect(row("log_every")).toBeUndefined();
  expect(screen.queryByRole("group", { name: "Deprecated settings it was saved with" })).toBeNull();
  expect(screen.getByText("1 deprecated setting, not used here")).toBeTruthy();
});
