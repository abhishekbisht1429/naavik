/** What a session file asks at launch (`ask_at_launch`), in the mission builder: each recipe is told the places
 * it does not give yet, with the two ways to give one (an override, a vary), which add its row. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json } from "../../api/testing";
import { routeTree } from "../../app/router";
import { type Mission, type MissionAddress, unanswered } from "./draft";

afterEach(cleanup);

const BASE = "configs/base.yaml";
const LR: MissionAddress = { component: "optimizer", path: ["kwargs", "lr"] };
const CHECKPOINT: MissionAddress = { component: null, path: ["trained_model", "model_checkpoint_path"] };
const place = (at: string[], address: MissionAddress, asked: boolean): Model<"PlaceAddress"> => ({ at, address, field_schema: null, asked, deprecated: null });
const ADDRESSES: Model<"SessionAddresses"> = { path: BASE, places: [
  place(["session_config", "rng_seed"], { component: null, path: ["session_config", "rng_seed"] }, false),
  place(["resources", "optimizer", "kwargs", "lr"], LR, true),
] };
const DRAFT: Mission = {
  format_version: 1, name: "base", project_file: "naavik-project.yaml", base: { config_file: BASE },
  jobs: { run: { per_experiment: { cpus: 2, walltime: "00:10:00" }, recipes: [{ name: "base" }] } },
};

test("a recipe gives an asked place by an override, a vary, or where it writes the checkpoint it analyses", () => {
  const asked = [LR, CHECKPOINT];
  expect(unanswered({ name: "r" }, asked)).toEqual(asked);
  expect(unanswered({ name: "r", overrides: [{ component: "optimizer", path: "kwargs.lr", value: 0.1 }] }, asked)).toEqual([CHECKPOINT]);
  expect(unanswered({ name: "r", vary: [{ component: "optimizer", path: ["kwargs", "lr"], values: [0.1, 0.01] }] }, asked)).toEqual([CHECKPOINT]);
  // A row that gives no value yet gives nothing; null is a value.
  expect(unanswered({ name: "r", overrides: [{ component: "optimizer", path: "kwargs.lr" }] }, asked)).toEqual(asked);
  expect(unanswered({ name: "r", vary: [{ component: "optimizer", path: "kwargs.lr", values: [] }] }, asked)).toEqual(asked);
  expect(unanswered({ name: "r", overrides: [{ component: "optimizer", path: "kwargs.lr", value: null }] }, asked)).toEqual([CHECKPOINT]);
  // The checkpoint goes where an analysis session loads its model unless the recipe says where.
  expect(unanswered({ name: "r", from_mission: { id: "m" } }, asked)).toEqual([LR]);
  expect(unanswered({ name: "r", from_mission: { id: "m", into: { component: "optimizer", path: "kwargs.lr" } } }, asked)).toEqual([CHECKPOINT]);
});

test("the builder tells a recipe what the session asks, and Override it or Vary it adds the row", async () => {
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" });
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/missions/new?from=${BASE}&openedFrom=session`] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  const asked = within(await screen.findByLabelText("Asked at launch in recipe 1 of run"));
  expect(asked.getByText("optimizer: kwargs.lr")).toBeTruthy();
  expect(asked.queryByText(/rng_seed/)).toBeNull();
  fireEvent.click(asked.getByRole("button", { name: "Vary optimizer: kwargs.lr in recipe 1 of run" }));
  // Its row is there, for that place, its values to type: until they are, the place is still asked.
  const values = await screen.findByLabelText("Vary 1 of recipe 1 in run: values");
  expect(screen.getByRole<HTMLInputElement>("combobox", { name: "Vary 1 of recipe 1 in run: address" }).value).toBe("optimizer: kwargs.lr");
  expect(asked.getByText("give its value below")).toBeTruthy();
  expect(asked.queryByRole("button")).toBeNull();
  expect(screen.getByText("No values given yet")).toBeTruthy();
  fireEvent.change(values, { target: { value: "0.1, 0.01" } });
  await waitFor(() => expect(screen.queryByLabelText("Asked at launch in recipe 1 of run")).toBeNull());
  expect(screen.queryByText("No values given yet")).toBeNull();
});

test("a mapping that is asked is given in its own fields in the builder, and nothing is written for it before", async () => {
  const GROUP: MissionAddress = { component: "model", path: ["head"] };
  const schema = { type: "object", required: ["width"], properties: { width: { type: "integer" }, bias: { type: "boolean", default: true } } };
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" });
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`)
      return json({ path: BASE, places: [{ ...place(["model", "head"], GROUP, true), field_schema: schema }] });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/missions/new?from=${BASE}&openedFrom=session`] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Override model: head in recipe 1 of run" }));
  const row = within(await screen.findByRole("group", { name: "Override 1 of recipe 1 in run: value" }));
  const overrides = () => {
    const last = bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").at(-1)?.body as { mission: Mission } | undefined;
    return (last?.mission.jobs as Record<string, { recipes: { overrides?: unknown }[] }> | undefined)?.run?.recipes[0]?.overrides;
  };
  await waitFor(() => expect(overrides()).toEqual([{ component: "model", path: ["head"] }]));
  fireEvent.click(row.getByRole("button", { name: "Add fields for head" }));
  const width = row.getByRole("textbox", { name: "head.width" });
  fireEvent.change(width, { target: { value: "8" } });
  fireEvent.blur(width);
  await waitFor(() => expect(overrides()).toEqual([{ component: "model", path: ["head"], value: { width: 8 } }]));
  expect(screen.queryByLabelText("Asked at launch in recipe 1 of run")).toBeNull();
});
