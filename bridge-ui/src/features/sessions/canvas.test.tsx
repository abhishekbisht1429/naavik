/** The session canvas: laid out from the session's execution graph and
 * its files (pure), and the page against a fake bridge -- a component
 * opened, a shared value changed for every session sharing it, the
 * edit reviewed in the Changes window and saved. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { canvasLayout, type ExecutionGraph, sessionsSharing, SETTINGS } from "./canvas";
import { scopeOf } from "./SessionPage";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const FILE = "configs/base.yaml";
const SHARED = "configs/model.yaml";
const scalar = (text: string, tag: string, file = FILE) => ({ kind: "scalar", text, tag, origin: { kind: "base", file, override: null } });
const mapping = (entries: [string, unknown][]) => ({ kind: "mapping", entries: entries.map(([key, node]) => ({ key, node })) });

const SESSION = mapping([
  ["session_config", mapping([["components_package", scalar("project.components", "str")]])],
  ["optimizer", mapping([["lr", scalar("3e-4", "float", SHARED)]])],
  ["train", mapping([["clip", scalar("1.0", "float")]])],
  ["evaluate", mapping([])],
]) as never;

const COMPONENTS = [
  { instance: "optimizer", component: "adam", path: ["optimizer"] },
  { instance: "train", component: "train_step", path: ["train"] },
  { instance: "evaluate", component: "eval_step", path: ["evaluate"] },
];

function node(name: string, category: string, component = name, extra: Record<string, unknown> = {}) {
  return {
    name, id: name, component, category, requires: [], wraps: [], activates: [], reads: [], writes: [],
    cadence: null, keys_unknown: null, cadence_unknown: false, ...extra,
  };
}

const GRAPH = {
  session_type: "training", max_iterations: 10, epochs: null, planned: true,
  nodes: [
    node("optimizer", "resource", "adam"),
    node("logger", "hook", "console_logger", { keys_unknown: "its keys are set in its constructor" }),
    node("train", "step", "train_step"),
    node("evaluate", "step", "eval_step"),
  ],
  edges: [
    { source: "train", target: "optimizer", kind: "requires", asked: "optimizer" },
    { source: "evaluate", target: "train", kind: "reads", asked: "loss" },
  ],
  role_bindings: [], consumer_bindings: [], imported: [], dataflow: [], setup: [], pre_iteration: [],
  steps: [
    { node: "train", method: "step" },
    { node: "train", method: "after" },
    { node: "evaluate", method: "step" },
  ],
  post_iteration: [], teardown: [], text: "",
} as unknown as ExecutionGraph;

const FILES = {
  files: [
    { path: FILE, kind: "session", problem: null, session_type: "training" },
    { path: "configs/large.yaml", kind: "session", problem: null, session_type: "training" },
    { path: SHARED, kind: "fragment", problem: null, session_type: null },
    { path: "missions/sweep.yaml", kind: "mission", problem: null, session_type: null },
  ],
  references: [
    { source: FILE, target: SHARED, relation: "includes", at: null },
    { source: "configs/large.yaml", target: SHARED, relation: "includes", at: null },
    { source: "missions/sweep.yaml", target: FILE, relation: "runs", at: null },
  ],
  problems: [],
} as never;

describe("the canvas laid out", () => {
  const layout = canvasLayout({ graph: GRAPH, base: SESSION, sessionFile: FILE, components: COMPONENTS, files: FILES, changed: ["optimizer.lr", "train"] });
  const byId = new Map(layout.nodes.map((item) => [item.id, item]));

  it("puts the steps in a lane in the order they run, once each", () => {
    const steps = layout.nodes.filter((item) => item.kind === "step");
    expect(steps.map((item) => item.id)).toEqual(["train", "evaluate"]);
    expect(new Set(steps.map((item) => item.y)).size).toBe(1);
    expect(steps[0]!.x).toBeLessThan(steps[1]!.x);
    expect(layout.edges.filter((edge) => edge.kind === "order").map((edge) => [edge.source, edge.target])).toEqual([["train", "evaluate"]]);
  });

  it("groups the others by where their entry comes from, above the lane", () => {
    expect(byId.get("optimizer")).toMatchObject({ group: "shared", origin: SHARED, sharedWith: 1, changed: 1 });
    expect(byId.get("logger")).toMatchObject({ group: "defaults", kind: "hook", keysUnknown: "its keys are set in its constructor" });
    expect(byId.get("train")).toMatchObject({ group: "own", changed: 1 });
    expect(layout.nodes.filter((item) => item.kind === "group").map((item) => item.label)).toEqual(["Shared", "Framework defaults"]);
    expect(byId.get(SETTINGS)).toMatchObject({ kind: "settings", entry: ["session_config"] });
    expect(byId.get("optimizer")!.y).toBeLessThan(byId.get("train")!.y);
  });

  it("draws a read from the key's writer to its reader", () => {
    expect(layout.edges.find((edge) => edge.kind === "reads")).toMatchObject({ source: "train", target: "evaluate", label: "loss" });
    expect(layout.edges.find((edge) => edge.kind === "requires")).toMatchObject({ source: "train", target: "optimizer" });
  });

  it("knows the other sessions a shared file reaches, and a change's scope", () => {
    expect(sessionsSharing(FILES, SHARED, FILE)).toEqual(["configs/large.yaml"]);
    const scopes = { optimizer: "shared" as const };
    expect([scopeOf(scopes, "optimizer.lr"), scopeOf(scopes, "optimizer_b.lr"), scopeOf(scopes, "train.clip")]).toEqual([
      "shared",
      "this_session",
      "this_session",
    ]);
  });
});

const VIEW = {
  path: FILE, sha256: "s1", text: "",
  sources: [
    { path: FILE, sha256: "s1", included_by: null },
    { path: SHARED, sha256: "s2", included_by: FILE },
  ],
  session: SESSION, components: COMPONENTS, problems: [],
};

const posted = (sent: (Sent & { url: URL })[], path: string) => sent.filter((item) => item.method === "POST" && item.url.pathname === path);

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

function bridge(graph: Response | (() => Response) = () => json(GRAPH)) {
  let saved = false;
  return (url: URL, sent: Sent): Response | undefined => {
    if (url.pathname === `/api/v1/configs/${FILE}`) return json(VIEW);
    if (url.pathname === `/api/v1/sessions/${FILE}/execution-graph`) return typeof graph === "function" ? graph() : graph;
    if (url.pathname === "/api/v1/config-graph") return json(FILES);
    if (url.pathname === "/api/v1/catalog/components" || url.pathname === "/api/v1/catalog/roles") return json([]);
    if (url.pathname === "/api/v1/configs/resolve") return json({ ...VIEW, conflict: false });
    if (url.pathname === "/api/v1/session-edits/plan") {
      const body = sent.body as { changes: { scope: string }[] };
      if (body.changes.some((change) => change.scope === "this_session" && saved === false && body.changes.length > 1))
        return json({ code: "invalid", message: "refused", problems: [] }, 422);
      return json({
        placed: body.changes.map((_, change) => ({ change, file: SHARED, shared_with: ["configs/large.yaml", "missions/sweep.yaml"] })),
        would_write: [{ path: SHARED, text: "optimizer:\n  lr: 1e-3\n" }],
        problems: [],
        checks: [{ session: FILE, problems: [] }, { session: "configs/large.yaml", problems: ["lr is too large"] }],
        saveable: true,
      });
    }
    if (url.pathname === "/api/v1/session-edits" && sent.method === "POST") {
      saved = true;
      return json([{ path: SHARED, sha256: "s3" }], 201);
    }
    return undefined;
  };
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

/** A node of the canvas: React Flow shows a node once it has measured it,
 * which jsdom cannot (the browser flows check it is seen); its chunk is
 * loaded on first use. */
const canvasNode = (name: string) => screen.findByLabelText(`Open ${name}`, { selector: "button" }, { timeout: 4000 });

test("a shared value changed for every session sharing it is reviewed, checked and saved", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, bridge());
  fireEvent.click(await canvasNode("optimizer"));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getAllByText(`from ${SHARED}`).length).toBeGreaterThan(0);      // the entry, and its value
  fireEvent.click(within(dialog).getByLabelText(`All 2 sessions sharing ${SHARED}`));
  expect(within(dialog).getByText("configs/large.yaml")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("optimizer.lr"), { target: { value: "1e-3" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));

  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText("optimizer.lr")).toBeTruthy();
  expect(await within(changes).findByText("configs/large.yaml: lr is too large")).toBeTruthy();
  expect(within(changes).getByText(/3 sessions/)).toBeTruthy();
  expect(posted(sent, "/api/v1/session-edits/plan").at(-1)?.body).toEqual({
    session_file: FILE,
    sources: [{ path: FILE, sha256: "s1" }, { path: SHARED, sha256: "s2" }],
    changes: [{ override: { path: "optimizer.lr", value: { text: "1e-3", tag: "float" } }, scope: "shared" }],
  });
  fireEvent.click(within(changes).getByLabelText("Show source"));
  expect(within(changes).getByText(/lr: 1e-3/)).toBeTruthy();

  fireEvent.click(within(changes).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits")).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
}, 15_000);

test("a change is this session's unless asked, and undone or discarded from the review", async () => {
  const { sent } = renderAt(`/sessions/${FILE}`, bridge());
  fireEvent.click(await canvasNode("train"));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByText("A change here applies to")).toBeNull();      // its own entry
  fireEvent.change(within(dialog).getByLabelText("train.clip"), { target: { value: "2.0" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  const changes = await screen.findByRole("region", { name: "Changes" });
  expect(within(changes).getByText(/this session/)).toBeTruthy();
  await waitFor(() => expect(posted(sent, "/api/v1/session-edits/plan").length).toBeGreaterThan(0));
  expect((posted(sent, "/api/v1/session-edits/plan").at(-1)?.body as { changes: { scope: string }[] }).changes[0]!.scope).toBe("this_session");
  fireEvent.click(within(changes).getByRole("button", { name: "Undo train.clip" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());

  fireEvent.click(await canvasNode("Session settings"));
  const settings = await screen.findByRole("dialog");
  fireEvent.change(within(settings).getByLabelText("session_config.components_package"), { target: { value: "other" } });
  fireEvent.click(within(settings).getByRole("button", { name: "Done" }));
  fireEvent.click(within(await screen.findByRole("region", { name: "Changes" })).getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Changes" })).toBeNull());
  expect(posted(sent, "/api/v1/session-edits")).toHaveLength(0);
}, 15_000);

test("a framework default says it is not written; a graph that cannot be planned says why", async () => {
  renderAt(`/sessions/${FILE}`, bridge());
  fireEvent.click(await canvasNode("logger"));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/A framework default/)).toBeTruthy();
  expect(within(dialog).getByText(/its keys are set in its constructor/)).toBeTruthy();
  cleanup();
  renderAt(`/sessions/${FILE}`, bridge(() => json({ code: "project_code_failed", message: "importing project.components failed", problems: [] }, 422)));
  expect(await screen.findByText("importing project.components failed")).toBeTruthy();
}, 15_000);
