/** An analysis of a launch's checkpoints, started from that launch's page: its box has the overrides and the
 * values to vary of a mission file's recipe, and it is launched with them. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider, type OperationRequest } from "../../api/hooks";
import type { Model } from "../../api/models";
import { json } from "../../api/testing";
import { LaunchAnalysis } from "./LaunchSession";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const FILE = "configs/analysis.yaml";
const DEFAULTS = { warnings: [], host: "box", host_from: "project", scheduler: "host", code_from: "commit", gpus: 1, walltime: null, cpus: 4, memory: null, gpu_pool: "all", refused: null };
const place = (at: string[], asked: boolean, schema: Record<string, unknown> | null): Model<"PlaceAddress"> =>
  ({ at, address: { component: null, path: at }, field_schema: schema, asked, deprecated: null });
/** The analysis session's places; it asks its batch size at launch. */
const ADDRESSES: Model<"SessionAddresses"> = { path: FILE, places: [
  place(["session_config", "rng_seed"], false, { type: "integer" }),
  place(["session_config", "max_iterations"], false, { type: "integer" }),
  place(["data", "batch_size"], true, { type: "integer" }),
] };
const SUMMARY = { kind: "launch", mission: null, session_file: FILE, mission_file: null, host: "box",
  experiments: ["run/at-4/000"], would_do: ["start run/at-4/000 on box"], copies: [] };
const ANALYSED = { mission: "train-1", picks: { "lr1/s1": [4] } };

type Checked = OperationRequest<"launch"> & { gpus?: number | null };

/** What the bridge says of the combinations of a seed varied over 1 and 2. */
const SEEDS: Model<"VaryCombinationsView"> = { settings: ["session_config.rng_seed"], total: 2, running: 2, problems: [],
  combinations: [{ values: [1], runs: true, rules: [] }, { values: [2], runs: true, rules: [] }] };
const NOTHING_VARIED: Model<"VaryCombinationsView"> = { settings: [], total: 1, running: 1, problems: [], combinations: [{ values: [], runs: true, rules: [] }] };

/** The box of an analysis of `ANALYSED` with the session file, opened; what it asked to be prepared, and what it
 * asked to be checked against its GPUs before (`check`: what that check answers). */
async function open(check: (asked: Checked) => string[] = () => [], combinations = NOTHING_VARIED) {
  const prepared: OperationRequest<"launch">[] = [];
  const checked: Checked[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
    const path = decodeURIComponent(url.pathname);
    if ((input instanceof Request ? input.method : init?.method ?? "GET") === "POST") {
      const text = input instanceof Request ? await input.clone().text() : String(init?.body ?? "");
      if (path === "/api/v1/session-edits/launch-check") {
        checked.push(JSON.parse(text));
        return json({ problems: check(checked.at(-1)!), gpus_needed: 0, warnings: [] });
      }
      if (path === "/api/v1/vary-combinations") return json(combinations);
      if (path !== "/api/v1/operations/launch/prepare") return json({ code: "failed", message: "not served", problems: [] }, 400);
      prepared.push(JSON.parse(text));
      return json({ prepared: "p1", kind: "launch", mission: null, expires: "2026-12-06T12:10:00Z", warnings: [], summary: SUMMARY });
    }
    if (path === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (path === "/api/v1/hosts") return json({ warnings: [], items: [{ name: "box", transport: "ssh", scheduler: "host", problem: null }] });
    if (path === `/api/v1/session-addresses/${FILE}`) return json(ADDRESSES);
    if (path === `/api/v1/configs/${FILE}`) return json({ path: FILE, sources: [{ path: FILE, sha256: "abc" }] });
    return path === `/api/v1/launch-defaults/${FILE}` ? json(DEFAULTS) : json({});
  }) as typeof fetch;
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>
          <LaunchAnalysis session={FILE} analysed={ANALYSED} title="Analyse 1 selected checkpoint of train-1" suggestedHost={null}
            whenRefused={null} onClose={() => undefined} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { dialog: within(await screen.findByRole("dialog", { name: "Analyse 1 selected checkpoint of train-1" })), prepared, checked };
}

/** A row of `kind` added in the box, for the place `address`, with `text` typed as its value(s). */
async function addRow(dialog: ReturnType<typeof within>, kind: "Override" | "Vary", address: string, text: string) {
  fireEvent.click(await dialog.findByRole("button", { name: kind === "Vary" ? "Add a vary row" : "Add an override" }));
  const box = await dialog.findByRole("combobox", { name: `${kind} 1: address` });
  fireEvent.click(box);
  // Among its own options: the other row's select lists the same places.
  await waitFor(() => expect(box.getAttribute("aria-controls")).toBeTruthy());
  fireEvent.click(await within(document.getElementById(box.getAttribute("aria-controls")!)!).findByRole("option", { name: address, hidden: true }));
  fireEvent.change(dialog.getByLabelText(`${kind} 1: ${kind === "Vary" ? "values" : "value"}`), { target: { value: text } });
}

test("an analysis is launched with the overrides and the values to vary given in its box", async () => {
  const { dialog, prepared } = await open();
  const rows = within(await dialog.findByLabelText("Overrides and values to vary"));
  fireEvent.change(within(await dialog.findByLabelText("Asked at launch")).getByLabelText(/data\.batch_size/), { target: { value: "8" } });
  await addRow(rows, "Override", "session_config.max_iterations", "3");
  await addRow(rows, "Vary", "session_config.rng_seed", "1, 2");
  const preview = dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  expect(await dialog.findByText("start run/at-4/000 on box")).toBeTruthy();
  // The same launch of the session file's mission, of what is analysed, with the rows as a recipe holds them.
  expect(prepared.at(-1)).toMatchObject({
    analysed: ANALYSED, edit: { base_file: FILE },
    overrides: [{ path: ["session_config", "max_iterations"], value: 3 }],
    vary: [{ path: ["session_config", "rng_seed"], values: [1, 2] }],
  });

  // A row changed since: what is shown is of the earlier ones, so it is previewed again first.
  fireEvent.change(rows.getByLabelText("Vary 1: values"), { target: { value: "1, 2, 3" } });
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Launch" }).disabled).toBe(true);
});

test("a place the session asks at launch is given by a row that varies it, and no row is sent where none is made", async () => {
  const { dialog, prepared } = await open();
  const rows = within(await dialog.findByLabelText("Overrides and values to vary"));
  expect(await dialog.findByLabelText("Asked at launch")).toBeTruthy();
  await addRow(rows, "Vary", "data.batch_size", "8, 16");
  await waitFor(() => expect(dialog.queryByLabelText("Asked at launch")).toBeNull());      // given: not asked for again
  const preview = dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  await dialog.findByText("start run/at-4/000 on box");
  expect(prepared.at(-1)!.vary).toEqual([{ path: ["data", "batch_size"], values: [8, 16] }]);
  expect("overrides" in prepared.at(-1)!).toBe(false);
});

test("what is checked against the GPUs before a launch is what is launched: its rows and what it analyses too", async () => {
  // The session as its file has it does not fit; with the override of the box's row it does.
  const unfit = "session_config.device is 'cuda' but the group requests no GPUs";
  const { dialog, prepared, checked } = await open((asked) => (asked.overrides?.length ? [] : [unfit]));
  const rows = within(await dialog.findByLabelText("Overrides and values to vary"));
  fireEvent.change(within(await dialog.findByLabelText("Asked at launch")).getByLabelText(/data\.batch_size/), { target: { value: "8" } });
  const preview = dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  expect(await dialog.findByText(unfit)).toBeTruthy();
  expect(preview.disabled).toBe(true);

  await addRow(rows, "Override", "session_config.max_iterations", "3");
  await addRow(rows, "Vary", "session_config.rng_seed", "1, 2");
  await waitFor(() => expect(dialog.queryByText(unfit)).toBeNull());
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  await dialog.findByText("start run/at-4/000 on box");
  // One description of the launch, sent to both: the check's is the launch's, less how it is run.
  const { edit, analysed, overrides, vary } = prepared.at(-1)!;
  expect(checked.at(-1)).toEqual({ edit, analysed, overrides, vary, host: checked.at(-1)!.host, gpus: checked.at(-1)!.gpus });
  expect(overrides).toHaveLength(1);
  expect(vary).toHaveLength(1);
});

test("an analysis leaves out the combinations unticked in its box: checked and launched with the same rules", async () => {
  const { dialog, prepared, checked } = await open(undefined, SEEDS);
  const rows = within(await dialog.findByLabelText("Overrides and values to vary"));
  fireEvent.change(within(await dialog.findByLabelText("Asked at launch")).getByLabelText(/data\.batch_size/), { target: { value: "8" } });
  await addRow(rows, "Vary", "session_config.rng_seed", "1, 2");
  fireEvent.click(await rows.findByRole("button", { name: /All 2 combinations run/ }));
  fireEvent.click(rows.getByRole("checkbox", { name: "Run session_config.rng_seed = 2" }));
  const rules = { skip_combinations_with: [{ "session_config.rng_seed": 2 }] };
  await waitFor(() => expect(checked.at(-1)!.selection_rules).toEqual(rules));
  const preview = dialog.getByRole<HTMLButtonElement>("button", { name: "Preview" });
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  await dialog.findByText("start run/at-4/000 on box");
  expect(prepared.at(-1)!.selection_rules).toEqual(rules);
});
