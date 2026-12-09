import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

const entry = (name: string, kind: string, origin: string, config_schema: object = {}) => ({
  name, kind, origin, config_schema, summary: `${name} summary`, group: "resources", implementation: `x.${name}`,
  session_types: ["training"], description: null, reads: [], writes: [], activates: [], singleton: false,
  rank_zero_only: false, deprecated: null, dependencies: [],
});

const TIMER_SCHEMA = {
  type: "object", required: ["call_every"],
  properties: { call_every: { type: "integer" }, label: { anyOf: [{ type: "string" }, { type: "null" }], default: null }, verbose: { type: "boolean", default: false } },
};

const CATALOG = [entry("timer", "hook", "framework", TIMER_SCHEMA), entry("my_data", "resource", "project"), entry("train", "step", "project")];

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url, sent)));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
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
  return { router, sent: bridge.sent };
}

const campaign = { name: "vit", description: "", folder: "campaigns/vit", problem: null,
  sessions: ["campaigns/vit/sessions/small.yaml"], missions: [], shared_components: ["campaigns/vit/shared-components/optim.yaml"] };
const scalar = (text: string, tag: string, file: string) => ({ kind: "scalar", text, tag, origin: { kind: "base", file, override: null } });

function repository(url: URL, sent: Sent): Response | undefined {
  if (url.pathname === "/api/v1/catalog/components") return json(CATALOG);
  if (url.pathname === "/api/v1/campaigns") return json([campaign]);
  if (url.pathname === "/api/v1/outside-campaigns") return json({ shared_components: ["shared-components/timer.yaml"], in_no_campaign: [] });
  if (url.pathname === "/api/v1/config-graph") return json({ files: [], references: [] });
  if (url.pathname === "/api/v1/configs/campaigns/vit/sessions/small.yaml")
    return json({ path: "campaigns/vit/sessions/small.yaml", sha256: "s", text: "", sources: [], problems: [],
      session: { kind: "mapping", entries: [
        { key: "my_data", node: { kind: "mapping", entries: [{ key: "size", node: scalar("4", "int", "campaigns/vit/sessions/small.yaml") }] } },
        { key: "optimizer", node: { kind: "mapping", entries: [{ key: "lr", node: scalar("0.1", "float", "campaigns/vit/shared-components/optim.yaml") }] } },
      ] },
      components: [{ instance: "my_data", component: "my_data", path: ["my_data"] }, { instance: "optimizer", component: "adam", path: ["optimizer"] }] });
  if (url.pathname === "/api/v1/sessions/campaigns/vit/sessions/small.yaml/execution-graph")
    return json({ nodes: [{ name: "my_data", component: "my_data", category: "resource" }, { name: "event_emitter", component: "event_emitter", category: "resource" }] });
  if (url.pathname === "/api/v1/shared-components" && sent.method === "POST") return json({ path: "shared-components/timer-fast.yaml", sha256: "n" }, 201);
  return undefined;
}

/** In the New shared component dialog (the insert dialog's chooser): the framework's hook `name`,
 * then Next. */
async function chooseClass(dialog: HTMLElement, name: string) {
  fireEvent.click(await within(within(dialog).getByLabelText("Sources")).findByText("Naavik"));
  fireEvent.click(within(dialog).getByRole("tab", { name: "Hooks" }));
  fireEvent.click(await within(within(dialog).getByLabelText("New hooks")).findByRole("button", { name }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
  expect(await within(dialog).findByLabelText("Component class")).toBeTruthy();
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("the components page lists the component classes by category and origin, and a session's components by level", async () => {
  renderAt("/components", repository);
  expect(await screen.findByLabelText("Shared file shared-components/timer.yaml")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "Component classes" }));
  const catalog = await screen.findByRole("tabpanel", { name: "Component classes" });
  expect(await within(catalog).findByText("timer")).toBeTruthy();
  expect(within(within(catalog).getByLabelText("Hooks: Naavik components")).getByText("timer")).toBeTruthy();
  expect(within(within(catalog).getByLabelText("Resources: repo components")).getByText("my_data")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "Configured" }));
  fireEvent.click((await screen.findAllByLabelText("Where"))[0]!);
  fireEvent.click(await screen.findByRole("option", { name: "Campaign vit", hidden: true }));
  expect(await screen.findByLabelText("Shared file campaigns/vit/shared-components/optim.yaml")).toBeTruthy();
  fireEvent.click(screen.getAllByLabelText("Session")[0]!);
  fireEvent.click(await screen.findByRole("option", { name: "campaigns/vit/sessions/small.yaml", hidden: true }));
  const table = await screen.findByRole("table", { name: "The session's components" });
  const level = (name: string) => within(within(table).getByText(name).closest("tr")!).getAllByText(/session|campaign|default/)[0]!.textContent;
  await waitFor(() => expect(level("event_emitter")).toBe("framework default"));
  expect(level("my_data")).toBe("this session");
  expect(level("optimizer")).toBe("shared in campaign");
});

test("New shared component fills a component class's form and saves it as a shared file", async () => {
  const { sent } = renderAt("/components", repository);
  fireEvent.click(await screen.findByRole("button", { name: "New shared component" }));
  const dialog = await screen.findByRole("dialog", { name: "New shared component" });
  await chooseClass(dialog, "timer");
  const save = within(dialog).getByRole("button", { name: "Save" });
  expect(await within(dialog).findByText("call_every is required")).toBeTruthy();
  expect(save.hasAttribute("disabled")).toBe(true);
  const callEvery = within(dialog).getByLabelText("timer.call_every");
  fireEvent.change(callEvery, { target: { value: "5" } });
  fireEvent.blur(callEvery);
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "timer#fast" } });
  fireEvent.click(save);
  expect(await within(dialog).findByText("Saved to shared-components/timer-fast.yaml")).toBeTruthy();
  expect(sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/shared-components")?.body).toEqual({
    entry: "timer#fast", values: { call_every: 5 }, campaign: null, fragment: null, components_package: null });
});

test("New shared component's values are the form a session's component has: nested fields and lists", async () => {
  const scheduled = entry("scheduled", "hook", "framework", {
    type: "object", required: ["optimizer"],
    properties: {
      optimizer: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
      stages: { anyOf: [{ type: "array", items: { type: "object", properties: { name: { type: "string" } } } }, { type: "null" }], default: null },
    },
  });
  const { sent } = renderAt("/components", (url, made) =>
    url.pathname === "/api/v1/catalog/components" ? json([...CATALOG, scheduled]) : repository(url, made));
  fireEvent.click(await screen.findByRole("button", { name: "New shared component" }));
  const dialog = await screen.findByRole("dialog", { name: "New shared component" });
  await chooseClass(dialog, "scheduled");
  const save = within(dialog).getByRole("button", { name: "Save" });
  expect(within(dialog).getByText("optimizer is required")).toBeTruthy();
  expect(save.hasAttribute("disabled")).toBe(true);

  fireEvent.click(within(dialog).getByRole("button", { name: "Add fields for scheduled.optimizer" }));
  const name = await within(dialog).findByLabelText("scheduled.optimizer.name");
  fireEvent.change(name, { target: { value: "AdamW" } });
  fireEvent.blur(name);
  // A list of mappings: an item added, a field of it filled in.
  fireEvent.click(within(dialog).getByRole("button", { name: "Add an item to scheduled.stages" }));
  const stage = await within(dialog).findByRole("group", { name: "scheduled.stages.0" });
  fireEvent.click(within(stage).getByRole("button", { name: "+ name" }));
  const stageName = within(stage).getByLabelText("scheduled.stages.0.name");
  fireEvent.change(stageName, { target: { value: "StepLR" } });
  fireEvent.blur(stageName);

  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/shared-components")?.body)
    .toMatchObject({ entry: "scheduled", values: { optimizer: { name: "AdamW" }, stages: [{ name: "StepLR" }] } }));
});

test("a campaign's shared components tab makes a new one at the level it shows", async () => {
  const { sent } = renderAt("/campaigns/vit", (url, made) =>
    url.pathname === "/api/v1/campaigns/vit" ? json(campaign) : repository(url, made));
  fireEvent.click(await screen.findByRole("tab", { name: /^Shared/ }));
  const shared = await screen.findByLabelText("Shared components");
  fireEvent.click(within(shared).getAllByRole("button", { name: "New shared component" })[0]!);
  const dialog = await screen.findByRole("dialog", { name: "New shared component" });
  await chooseClass(dialog, "timer");
  const callEvery = await within(dialog).findByLabelText("timer.call_every");
  fireEvent.change(callEvery, { target: { value: "5" } });
  fireEvent.blur(callEvery);
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/shared-components")?.body)
    .toMatchObject({ entry: "timer", campaign: "vit" }));
});

test("New shared component in a campaign is made at the level whose tab is open, or the other one chosen", async () => {
  const { sent } = renderAt("/campaigns/vit", (url, made) =>
    url.pathname === "/api/v1/campaigns/vit" ? json(campaign) : repository(url, made));
  fireEvent.click(await screen.findByRole("tab", { name: /^Shared/ }));
  const shared = await screen.findByLabelText("Shared components");
  fireEvent.click(within(shared).getByRole("tab", { name: /^Global components/ }));
  fireEvent.click(within(shared).getByRole("button", { name: "New shared component" }));
  const dialog = await screen.findByRole("dialog", { name: "New shared component" });
  await chooseClass(dialog, "timer");
  const callEvery = await within(dialog).findByLabelText("timer.call_every");
  fireEvent.change(callEvery, { target: { value: "5" } });
  fireEvent.blur(callEvery);
  expect((within(dialog).getByRole("radio", { name: "Global" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/shared-components")?.body)
    .toMatchObject({ entry: "timer", campaign: null }));
});

test("New shared component chooses its component class and name as the insert dialog does, and goes back to it", async () => {
  renderAt("/components", repository);
  fireEvent.click(await screen.findByRole("button", { name: "New shared component" }));
  const dialog = await screen.findByRole("dialog", { name: "New shared component" });
  // The project's first: its steps.
  expect(await within(within(dialog).getByLabelText("New steps")).findByRole("button", { name: "train" })).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(within(within(dialog).getByLabelText("Sources")).getByText("Naavik"));
  fireEvent.click(within(dialog).getByRole("tab", { name: "Hooks" }));
  fireEvent.click(await within(within(dialog).getByLabelText("New hooks")).findByRole("button", { name: "timer" }));
  fireEvent.change(within(dialog).getByLabelText("Instance suffix"), { target: { value: "fast" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
  expect(await within(dialog).findByLabelText("Component class")).toBeTruthy();
  expect(within(dialog).getByLabelText("Name")).toHaveProperty("value", "timer#fast");
  fireEvent.click(within(dialog).getByRole("button", { name: "Component classes" }));
  expect(await within(dialog).findByLabelText("Sources")).toBeTruthy();
});

test("in New shared component, changing the category keeps the source chosen, an empty one saying so", async () => {
  renderAt("/components", repository);
  fireEvent.click(await screen.findByRole("button", { name: "New shared component" }));
  const dialog = await screen.findByRole("dialog", { name: "New shared component" });
  expect(await within(within(dialog).getByLabelText("New steps")).findByRole("button", { name: "train" })).toBeTruthy();
  // The project has no hooks: the tab shows that, still the project's.
  fireEvent.click(within(dialog).getByRole("tab", { name: "Hooks" }));
  expect(within(dialog).getByText("repo has no hooks")).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "timer" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("tab", { name: "Resources" }));
  expect(within(within(dialog).getByLabelText("New resources")).getByRole("button", { name: "my_data" })).toBeTruthy();
});
