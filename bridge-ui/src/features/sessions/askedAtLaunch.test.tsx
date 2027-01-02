/** A session file that leaves a value to its launch (`ask_at_launch`): its launch box asks for each such
 * place, previews nothing until each has a value, and launches the session with them. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider, type OperationRequest } from "../../api/hooks";
import type { Model } from "../../api/models";
import { json } from "../../api/testing";
import { ASK_AT_LAUNCH } from "../configs/session";
import { LaunchSession } from "./LaunchSession";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

type Edit = NonNullable<OperationRequest<"launch">["edit"]>;

const FILE = "configs/a.yaml";
const DEFAULTS = { warnings: [], host: "box", host_from: "project", scheduler: "host", code_from: "commit", gpus: 1, walltime: null, cpus: 4, memory: null, gpu_pool: "all", refused: null };
const place = (at: string[], asked: boolean, schema: Record<string, unknown> | null): Model<"PlaceAddress"> =>
  ({ at, address: { component: null, path: at }, field_schema: schema, asked, deprecated: null });
/** The file asks its learning rate (a number) and its run's name (no schema). */
const ADDRESSES: Model<"SessionAddresses"> = { path: FILE, places: [
  place(["session_config", "rng_seed"], false, { type: "integer" }),
  place(["optimizer", "lr"], true, { type: "number", description: "The learning rate." }),
  place(["logger", "run_name"], true, null),
] };
/** A file asking values in a list, and under a key with a dot. */
const IN_LISTS: Model<"SessionAddresses"> = { path: FILE, places: [
  { at: ["model", "betas", 1], address: { component: null, path: ["model", "betas", "1"] }, field_schema: null, asked: true, deprecated: null },
  { at: ["model", "layers", "block.0"], address: { component: null, path: ["model", "layers", "block.0"] }, field_schema: { type: "number" }, asked: true, deprecated: null },
] };
const SUMMARY = { kind: "launch", mission: null, session_file: FILE, mission_file: null, host: "box",
  experiments: ["run/base/000"], would_do: ["start run/base/000 on box"], copies: [] };

/** The launch box of `edit`, opened; and what it asked to be prepared. */
async function open(edit: Edit, addresses = ADDRESSES) {
  const prepared: { edit: Edit }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
    const path = decodeURIComponent(url.pathname);
    if ((input instanceof Request ? input.method : init?.method ?? "GET") === "POST") {
      const text = input instanceof Request ? await input.clone().text() : String(init?.body ?? "");
      if (path === "/api/v1/session-edits/launch-check") return json({ problems: [], gpus_needed: 0 });
      if (path !== "/api/v1/operations/launch/prepare") return json({ code: "failed", message: "not served", problems: [] }, 400);
      prepared.push(JSON.parse(text));
      return json({ prepared: "p1", kind: "launch", mission: null, expires: "2026-12-06T12:10:00Z", warnings: [], summary: SUMMARY });
    }
    if (path === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (path === "/api/v1/hosts") return json({ warnings: [], items: [{ name: "box", transport: "ssh", scheduler: "host", problem: null }] });
    if (path === `/api/v1/session-addresses/${FILE}`) return json(addresses);
    return path === `/api/v1/launch-defaults/${FILE}` ? json(DEFAULTS) : json({});
  }) as typeof fetch;
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>
          <LaunchSession edit={edit} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  const launch = await screen.findByRole<HTMLButtonElement>("button", { name: "Launch" });
  await waitFor(() => expect(launch.disabled).toBe(false));
  fireEvent.click(launch);
  return { dialog: within(await screen.findByRole("dialog", { name: "Launch with" })), prepared };
}

const edit = (...overrides: Edit["overrides"] & object): Edit => ({ base_file: FILE, sources: [], overrides, includes: [] });

test("a value in a list and one under a key with a dot are asked for, and given where they are", async () => {
  const { dialog, prepared } = await open(edit(), IN_LISTS);
  const asked = within(await dialog.findByLabelText("Asked at launch"));
  fireEvent.change(asked.getByLabelText(/model\.betas\.1/), { target: { value: "0.95" } });
  fireEvent.change(asked.getByLabelText(/model\.layers\[block\.0\]/), { target: { value: "2" } });
  const preview = dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  await dialog.findByText("start run/base/000 on box");
  expect(prepared.at(-1)!.edit.overrides).toEqual([
    { path: "model.betas.1", value: { text: "0.95", tag: "float" } },
    { path: "model.layers[block.0]", value: { text: "2", tag: "float" } },
  ]);
});

test("each place the file asks is asked for in the box, and nothing is previewed until each has a value", async () => {
  const { dialog, prepared } = await open(edit());
  const asked = within(await dialog.findByLabelText("Asked at launch"));
  const preview = dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  expect(preview.disabled).toBe(true);
  expect(dialog.getByRole("status").textContent).toBe("Give optimizer.lr, logger.run_name first: the session asks them at launch");
  // What is not asked has no input here.
  expect(asked.queryByLabelText(/rng_seed/)).toBeNull();

  fireEvent.change(asked.getByLabelText(/optimizer\.lr/), { target: { value: "0.01" } });
  expect(preview.disabled).toBe(true);
  expect(dialog.getByRole("status").textContent).toBe("Give logger.run_name first: the session asks it at launch");
  fireEvent.change(asked.getByLabelText(/logger\.run_name/), { target: { value: "warm" } });
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  expect(await dialog.findByText("start run/base/000 on box")).toBeTruthy();
  // Launched with them: a value of the field's own kind where its schema says one, as written otherwise.
  expect(prepared.at(-1)!.edit.overrides).toEqual([
    { path: "optimizer.lr", value: { text: "0.01", tag: "float" } },
    { path: "logger.run_name", value: { text: "warm", tag: "str" } },
  ]);

  // A value changed since: what is shown is of the earlier one.
  fireEvent.change(asked.getByLabelText(/optimizer\.lr/), { target: { value: "0.02" } });
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Launch" }).disabled).toBe(true);
});

test("a mapping, a list and a choice are given in the fields the session's form has for them", async () => {
  const head = { type: "object", required: ["width"], properties: { width: { type: "integer" } } };
  const { dialog, prepared } = await open(edit(), { path: FILE, places: [
    place(["model", "head"], true, head), place(["model", "sizes"], true, { type: "array", items: { type: "integer" } }),
    place(["model", "compiled"], true, { type: "boolean" }) ] });
  const asked = within(await dialog.findByLabelText("Asked at launch"));
  const preview = dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  const field = (name: string) => within(asked.getByRole("group", { name }));
  fireEvent.click(field("model.head").getByRole("button", { name: "Add fields for head" }));
  const width = field("model.head").getByRole("textbox", { name: "head.width" });
  fireEvent.change(width, { target: { value: "8" } });
  fireEvent.blur(width);
  fireEvent.change(field("model.sizes").getByRole("textbox", { name: "New item of sizes" }), { target: { value: "4" } });
  fireEvent.click(field("model.sizes").getByRole("button", { name: "Add to sizes" }));
  expect(preview.disabled).toBe(true);
  fireEvent.click(asked.getByRole("combobox", { name: "model.compiled" }));
  fireEvent.click(await screen.findByRole("option", { name: "false", hidden: true }));
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  await dialog.findByText("start run/base/000 on box");
  expect(prepared.at(-1)!.edit.overrides).toEqual([
    { path: "model.head", value_yaml: '{"width": 8}' },
    { path: "model.sizes", value_yaml: "[4]" },
    { path: "model.compiled", value: { text: "false", tag: "bool" } },
  ]);
});

test("what the edit gives is not asked again, and what the edit itself leaves asked is", async () => {
  const { dialog } = await open(edit(
    { path: "optimizer.lr", value: { text: "0.1", tag: "float" } },
    { path: "logger.run_name", value: { text: "kept", tag: "str" } },
    { path: "session_config.rng_seed", value: { text: ASK_AT_LAUNCH, tag: "str" } },
  ));
  const asked = within(await dialog.findByLabelText("Asked at launch"));
  expect(asked.getAllByRole("textbox")).toHaveLength(1);
  expect(asked.getByLabelText(/session_config\.rng_seed/)).toBeTruthy();
});
