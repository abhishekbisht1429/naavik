/** A checkpoint field (its schema says `x-naavik-checkpoint`) has a way to
 * choose a launch's checkpoint beside its value, wherever it is drawn: a
 * component's parameter and an import's checkpoint in the session's form, a
 * mission's override and vary rows. What is chosen is written as a
 * reference, `launch:<launch>/<experiment>@<iteration or latest>`, said in
 * words under the field. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import type { Catalog } from "../configs/catalog";
import { Form, type FormProps } from "../configs/Form";
import type { ConfigNode, Schema, SessionComponent } from "../configs/session";
import type { Listed } from "../launches/checkpointSelection";
import { withSettings } from "../launches/listedForTests";
import type { Mission } from "../missions/draft";
import { CheckpointPicker } from "./CheckpointPicker";
import { parseReference, referenceSaid, referenceText } from "./references";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const TRAIN = "pretrain-20261129T090000Z-0123456789ab";
const PROBE = "probe-20261130T090000Z-0123456789ab";
const CHECKPOINT: Schema = { type: "string", "x-naavik-checkpoint": true, description: "the checkpoint to load" };
const ENTRY: Schema = { type: "object", required: ["checkpoint"], properties: {
  checkpoint: CHECKPOINT, instance_name: { type: "string" }, overwritten_dependencies: { type: "object" } } };

const mapping = (entries: [string, ConfigNode][] = []): ConfigNode => ({
  kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })),
});
const scalar = (text: string): ConfigNode => ({ kind: "scalar", text, tag: "str", origin: null });

/** Two experiments of `TRAIN`, each with a checkpoint at 100 and 200. */
const LISTED: Listed = {
  warnings: [], mission: TRAIN, where: "here",
  experiments: ["run/base/000", "run/base/001"].map((experiment, index) => withSettings({
    experiment, variant: [{ address: { path: ["session_config", "rng_seed"] }, value: index }],
    checkpoints: [100, 200].map((iteration) => ({
      path: `/runs/${experiment}/checkpoint_${iteration}.pt`, iteration, total_iterations: 200, created_at: null })),
  })),
};

function launch(id: string, analyses: string[] = []): Model<"Mission"> {
  return { mission: id, campaign: null, source_missions: analyses, trained_from: [], host: { transport: "ssh", name: "cluster" } } as unknown as Model<"Mission">;
}

/** The launches and `TRAIN`'s checkpoints, as the bridge lists them. */
function launches(url: URL): Response | undefined {
  if (url.pathname === "/api/v1/missions")
    return json({ warnings: [], items: [launch(PROBE, [TRAIN]), launch(TRAIN)], next_cursor: null, unreachable_hosts: [] });
  if (url.pathname === `/api/v1/missions/${TRAIN}/checkpoints`) return json(LISTED);
  return undefined;
}

function withBridge(element: ReactElement, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url, sent)));
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          {element}
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return bridge;
}

/** In the open picker: `TRAIN` chosen, then its `experiment`'s checkpoint at `iteration` picked. */
async function pick(experiment: string, iteration: number) {
  const dialog = await screen.findByRole("dialog");
  const launchBox = within(dialog).getByRole("combobox", { name: "Launch" });
  if ((launchBox as HTMLInputElement).value === "") {
    fireEvent.click(launchBox);
    fireEvent.click(await screen.findByRole("option", { name: /· pretrain \(on cluster\)/, hidden: true }));
  }
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: `Select ${experiment} at ${iteration}` }));
}

// -- the reference -------------------------------------------------------------------------------

test("a reference names a launch, an experiment and an iteration or the newest, and is said in words", () => {
  const reference = { launch: TRAIN, experiment: "run/base/000", iteration: 200 };
  expect(referenceText(reference)).toBe(`launch:${TRAIN}/run/base/000@200`);
  expect(parseReference(referenceText(reference))).toEqual(reference);
  expect(parseReference(`launch:${TRAIN}/run/base/000@latest`)).toEqual({ ...reference, iteration: null });
  expect(parseReference("/runs/run/base/000/checkpoint_200.pt")).toBeNull();
  expect(referenceSaid("/runs/x.pt")).toBeNull();
  expect(referenceSaid(`launch:${TRAIN}/run/base/000@latest`)).toEqual({
    said: `run/base/000 of ${TRAIN}, its newest complete checkpoint when launched; found where the run starts`, wrong: false });
  expect(referenceSaid(`launch:${TRAIN}@200`)?.wrong).toBe(true);
});

// -- the form ------------------------------------------------------------------------------------

function formOf(session: ConfigNode, schema: Schema, selected: (string | number)[], catalog: Partial<Catalog> = {}) {
  const onOverride = vi.fn();
  const props: FormProps = {
    session, base: session, baseFile: "session.yaml",
    components: [{ instance: "trained_model", component: "trained_model", path: ["trained_model"] } as SessionComponent],
    catalog: { components: new Map(), roles: [], schemaOf: () => schema, sessionConfigOf: () => undefined, ...catalog } as Catalog,
    problems: [], overrides: [], selected, onSelect: vi.fn(), onOverride, onReset: vi.fn(),
  };
  withBridge(<Form {...props} />, launches);
  return onOverride;
}

test("a checkpoint parameter has a checkpoint chosen beside it, written as a reference; another parameter has not", async () => {
  const schema: Schema = { type: "object", properties: { model_checkpoint_path: CHECKPOINT, device: { type: "string" } } };
  const onOverride = formOf(mapping([["trained_model", mapping([
    ["model_checkpoint_path", scalar("/runs/old.pt")], ["device", scalar("cpu")]])]]), schema, ["trained_model"]);
  expect(screen.queryByRole("button", { name: "Choose a checkpoint for trained_model.device" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose a checkpoint for trained_model.model_checkpoint_path" }));
  // Training launches are offered, analyses after them.
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("combobox", { name: "Launch" }));
  const options = (await screen.findAllByRole("option", { hidden: true })).map((option) => option.textContent);
  expect(options.findIndex((text) => text?.includes("· pretrain"))).toBeLessThan(options.findIndex((text) => text?.includes("· probe")));
  fireEvent.click(screen.getByRole("option", { name: /· pretrain \(on cluster\)/, hidden: true }));
  await pick("run/base/001", 100);
  expect(screen.getByLabelText("Chosen checkpoints").textContent).toContain("now /runs/run/base/001/checkpoint_100.pt");
  fireEvent.click(screen.getByRole("button", { name: "Use this checkpoint" }));
  expect(onOverride).toHaveBeenLastCalledWith({
    path: "trained_model.model_checkpoint_path", value: { text: `launch:${TRAIN}/run/base/001@100`, tag: "str" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("an import's checkpoint has a checkpoint chosen beside it, from the import entry's schema", () => {
  const session = mapping([["import_components", mapping([["backbone", mapping([
    ["checkpoint", scalar(`launch:${TRAIN}/run/base/000@latest`)], ["instance_name", scalar("backbone")]])]])]]);
  formOf(session, { type: "object" }, ["import_components", "backbone"], { importEntry: ENTRY });
  expect(screen.getByRole("button", { name: "Choose a checkpoint for import_components.backbone.checkpoint" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Choose a checkpoint for import_components.backbone.instance_name" })).toBeNull();
  expect(screen.getByLabelText("The checkpoint it names").textContent).toContain("its newest complete checkpoint when launched");
});

test("the picker takes the newest of the experiment picked when asked, and opens at the reference the field holds", async () => {
  const onPick = vi.fn();
  withBridge(<CheckpointPicker current={`launch:${TRAIN}/run/base/000@200`} onPick={onPick} onClose={vi.fn()} />, launches);
  const dialog = await screen.findByRole("dialog");
  const held = await within(dialog).findByRole("checkbox", { name: "Select run/base/000 at 200" });
  expect(held.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(within(dialog).getByRole("radio", { name: "its experiment's newest when launched" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Use this checkpoint" }));
  expect(onPick).toHaveBeenCalledWith([{ launch: TRAIN, experiment: "run/base/000", iteration: null }]);
});

// -- a mission's rows ----------------------------------------------------------------------------

const BASE = "configs/fine_tune.yaml";
const AT = ["import_components", "backbone", "checkpoint"];
const DRAFT: Mission = {
  format_version: 1, name: "fine_tune", project_file: "naavik-project.yaml", base: { config_file: BASE },
  jobs: { run: { per_experiment: { cpus: 2, walltime: "00:10:00" }, recipes: [{ name: "base", overrides: [] }] } },
};
const ADDRESSES: Model<"SessionAddresses"> = {
  path: BASE,
  places: [
    { at: ["session_config", "rng_seed"], address: { component: null, path: ["session_config", "rng_seed"] }, field_schema: { type: "integer" }, asked: false, deprecated: null },
    { at: AT, address: { component: null, path: AT }, field_schema: CHECKPOINT as Record<string, unknown>, asked: false, deprecated: null },
  ],
};

function builder() {
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview")
      return json({ warnings: [], experiments: [], problems: [], code_from: "working_tree", snapshot: null, data_migration: null });
    return launches(url) ?? (sent.method === "GET" ? undefined : undefined);
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/missions/new?from=${BASE}&openedFrom=session`] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  const previewed = () => bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview")
    .map((item) => (item.body as { mission: Mission }).mission).at(-1);
  return { previewed };
}

async function rowAt(field: "override" | "vary", address: string) {
  const what = field === "vary" ? "Vary" : "Override";
  fireEvent.click(await screen.findByRole("button", { name: `Add ${field === "vary" ? "a vary row" : "an override"} to recipe 1 in run` }));
  fireEvent.click(screen.getByRole("combobox", { name: `${what} 1 of recipe 1 in run: address` }));
  fireEvent.click(await screen.findByRole("option", { name: address }));
  return `${what} 1 of recipe 1 in run: ${field === "vary" ? "values" : "value"}`;
}

const recipeOf = (mission: Mission | undefined) =>
  (mission?.jobs as Record<string, { recipes: Record<string, unknown>[] }> | undefined)?.run?.recipes[0];

test("a mission's override of a checkpoint place has a checkpoint chosen; of another place, not", async () => {
  const { previewed } = builder();
  const label = await rowAt("override", AT.join("."));
  fireEvent.click(screen.getByRole("button", { name: `Choose a checkpoint for ${label}` }));
  await pick("run/base/000", 200);
  fireEvent.click(screen.getByRole("button", { name: "Use this checkpoint" }));
  const reference = `launch:${TRAIN}/run/base/000@200`;
  await waitFor(() => expect(screen.getByLabelText(label)).toHaveProperty("value", reference));
  await waitFor(() => expect(recipeOf(previewed())?.overrides).toEqual([{ path: AT, value: reference }]), { timeout: 3000 });
  expect(screen.getByLabelText("The checkpoint it names").textContent).toContain("iteration 200");
  fireEvent.click(screen.getByRole("combobox", { name: `Override 1 of recipe 1 in run: address` }));
  fireEvent.click(await screen.findByRole("option", { name: "session_config.rng_seed", hidden: true }));
  await waitFor(() => expect(screen.queryByRole("button", { name: `Choose a checkpoint for ${label}` })).toBeNull());
});

test("a mission's vary row of a checkpoint place takes several checkpoints: an experiment each", async () => {
  const { previewed } = builder();
  const label = await rowAt("vary", AT.join("."));
  fireEvent.click(screen.getByRole("button", { name: `Choose a checkpoint for ${label}` }));
  await pick("run/base/000", 200);
  await pick("run/base/001", 200);
  fireEvent.click(screen.getByRole("button", { name: "Use these 2 checkpoints" }));
  const references = [`launch:${TRAIN}/run/base/000@200`, `launch:${TRAIN}/run/base/001@200`];
  await waitFor(() => expect(screen.getByLabelText(label)).toHaveProperty("value", references.join(", ")));
  await waitFor(() => expect(recipeOf(previewed())?.vary).toEqual([{ path: AT, values: references }]), { timeout: 3000 });
});
