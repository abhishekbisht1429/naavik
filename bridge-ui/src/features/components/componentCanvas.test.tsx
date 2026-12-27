import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { AUTO_SAVE_KEY } from "../../ui/autoSave";

const SHARED = "shared-components/checkpointer.yaml";
const SESSION = "campaigns/example/sessions/train.yaml";
const scalar = (text: string, tag: string, file = SHARED) => ({
  kind: "scalar", text, tag, origin: { kind: "base", file, override: null },
});
const mapping = (values: Record<string, unknown>) => ({
  kind: "mapping", entries: Object.entries(values).map(([key, node]) => ({ key, node })),
});
const CATALOG = [{
  name: "checkpointer", kind: "hook", origin: "framework", summary: "Save checkpoints", group: "hooks",
  implementation: "naavik.components.builtin.Checkpointer", session_types: ["training"],
  description: null, reads: [], writes: [], activates: [], singleton: false, rank_zero_only: false,
  deprecated: null, dependencies: [],
  config_schema: { type: "object", properties: {
    checkpoint_every: { type: "integer", default: 10 }, checkpoint_first: { type: "boolean", default: false },
  } },
}];

function config(hash: string, every: number, first = false, file = SHARED) {
  return {
    path: file, sha256: hash, text: "", sources: [{ path: file, sha256: hash }], problems: [],
    components: [{ instance: "checkpointer", component: "checkpointer", path: ["checkpointer"] }],
    session: mapping({ checkpointer: mapping({
      checkpoint_every: scalar(String(every), "int", file), checkpoint_first: scalar(String(first), "bool"),
    }) }),
  };
}

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" });
    if (url.pathname === "/api/v1/catalog/components") return json(CATALOG);
    return answer(url, sent);
  });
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
  return { queries, sent: bridge.sent };
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("a shared edit retains its original file version through refreshes and uses a new version after discard or save", async () => {
  let disk = config("original", 10);
  const { queries, sent } = renderAt(`/components/checkpointer/${SHARED}`, (url, request) => {
    if (url.pathname === `/api/v1/configs/${SHARED}`) return json(disk);
    if (url.pathname === "/api/v1/configs/resolve") return json(disk);
    if (url.pathname === "/api/v1/shared-component-edits/plan") {
      const body = request.body as { edit: { sources: { sha256: string }[] } };
      return body.edit.sources[0]?.sha256 === disk.sha256
        ? json({ saveable: true, writable: true, problems: [], checks: [], would_write: { path: SHARED, text: "" } })
        : json({ code: "conflict", message: "The shared file changed", problems: [] }, 409);
    }
    if (url.pathname === "/api/v1/shared-component-edits") {
      disk = config("saved", 21, true);
      return json({ path: SHARED, sha256: disk.sha256 });
    }
    return undefined;
  });
  const field = await screen.findByLabelText("checkpointer.checkpoint_every", { exact: true });
  fireEvent.change(field, { target: { value: "12" } });
  const save = screen.getByRole("button", { name: "Save component" });
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));

  disk = config("external", 20, true);
  await act(async () => { await queries.invalidateQueries({ queryKey: ["/api/v1/configs/{path}"] }); });
  fireEvent.change(field, { target: { value: "13" } });
  await screen.findByText("The shared file changed");
  const plannedSources = () => (sent.filter(({ url }) => url.pathname === "/api/v1/shared-component-edits/plan")
    .at(-1)?.body as { edit: { sources: { sha256: string }[] } }).edit.sources;
  expect(plannedSources()).toEqual([{ path: SHARED, sha256: "original" }]);
  expect(save.hasAttribute("disabled")).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  await waitFor(() => expect((field as HTMLInputElement).value).toBe("20"));
  fireEvent.change(field, { target: { value: "21" } });
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  expect(plannedSources()).toEqual([{ path: SHARED, sha256: "external" }]);
  fireEvent.click(save);
  await screen.findByText("Saved", { selector: '[role="status"]' });
  await waitFor(() => expect((field as HTMLInputElement).value).toBe("21"));
  fireEvent.change(field, { target: { value: "22" } });
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  expect(plannedSources()).toEqual([{ path: SHARED, sha256: "saved" }]);
});

test("with auto-save on, a shared component edit is saved by itself once its plan says it may be", async () => {
  localStorage.setItem(AUTO_SAVE_KEY, "true");
  let disk = config("original", 10);
  const { sent } = renderAt(`/components/checkpointer/${SHARED}`, (url) => {
    if (url.pathname === `/api/v1/configs/${SHARED}`) return json(disk);
    if (url.pathname === "/api/v1/configs/resolve") return json(disk);
    if (url.pathname === "/api/v1/shared-component-edits/plan")
      return json({ saveable: true, writable: true, problems: [], checks: [], would_write: { path: SHARED, text: "" } });
    if (url.pathname === "/api/v1/shared-component-edits") {
      disk = config("saved", 12, true);
      return json({ path: SHARED, sha256: disk.sha256, version: "v1", history_problem: null });
    }
    return undefined;
  });
  const field = await screen.findByLabelText("checkpointer.checkpoint_every", { exact: true });
  fireEvent.change(field, { target: { value: "12" } });

  await screen.findByText("Saved", { selector: '[role="status"]' }, { timeout: 4000 });
  const saves = () => sent.filter(({ url, method }) => method === "POST" && url.pathname === "/api/v1/shared-component-edits");
  expect(saves()).toHaveLength(1);
  await waitFor(() => expect((field as HTMLInputElement).value).toBe("12"));
  expect(screen.getByRole("button", { name: "Save component" }).hasAttribute("disabled")).toBe(true);
});

test("the shared file's saved change is undone through its history, and the file read again", async () => {
  let disk = config("saved", 12, true);
  const { sent } = renderAt(`/components/checkpointer/${SHARED}`, (url, request) => {
    if (url.pathname === `/api/v1/configs/${SHARED}`) return json(disk);
    if (url.pathname === "/api/v1/config-versions/undo-state") return json({
      undo: { id: "v1", parent: null, time: "2026-12-09T10:00:00Z", origin: "shared canvas", summary: "set checkpoint_every",
        files: [SHARED], about: [SHARED], undoes: null, redoes: null, restores: null },
      redo: null, barrier: null, changed_outside: false });
    if (url.pathname === "/api/v1/config-versions/undo" && request.method === "POST") {
      disk = config("original", 10);
      return json({ id: "v2", parent: "v1", time: "2026-12-09T10:01:00Z", origin: "undo", summary: "undo",
        files: [SHARED], about: [SHARED], undoes: "v1", redoes: null, restores: null });
    }
    return undefined;
  });
  const field = await screen.findByLabelText("checkpointer.checkpoint_every", { exact: true });
  const undo = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
  await waitFor(() => expect(undo.disabled).toBe(false));

  fireEvent.click(undo);

  await waitFor(() => expect((field as HTMLInputElement).value).toBe("10"));
  expect(sent.filter(({ url, method }) => method === "POST" && url.pathname === "/api/v1/config-versions/undo")
    .map(({ body }) => body)).toEqual([{ kind: "session-configs", file: SHARED }]);
});

test("a session component with both shared values and local overrides opens that session's canvas", async () => {
  renderAt("/components", (url) => {
    if (url.pathname === "/api/v1/campaigns") return json([{
      name: "example", description: "", folder: "campaigns/example", problem: null,
      sessions: [SESSION], missions: [], shared_components: [SHARED],
    }]);
    if (url.pathname === "/api/v1/outside-campaigns") return json({ shared_components: [], in_no_campaign: [] });
    if (url.pathname === "/api/v1/config-graph") return json({ files: [], references: [], problems: [] });
    if (url.pathname === `/api/v1/configs/${SHARED}`) return json(config("shared", 10));
    if (url.pathname === `/api/v1/configs/${SESSION}`) return json(config("session", 20, false, SESSION));
    if (url.pathname === `/api/v1/sessions/${SESSION}/execution-graph`) return json({ nodes: [], imported: [] });
    return undefined;
  });
  fireEvent.click((await screen.findAllByLabelText("Where"))[0]!);
  fireEvent.click(await screen.findByRole("option", { name: "Campaign example", hidden: true }));
  const shared = await screen.findByLabelText(`Shared file ${SHARED}`);
  expect((await within(await within(shared).findByLabelText("Its components")).findByRole("link", { name: /^checkpointer/ })).getAttribute("href"))
    .toBe(`/components/checkpointer/${SHARED}`);
  fireEvent.click(screen.getAllByLabelText("Session")[0]!);
  fireEvent.click(await screen.findByRole("option", { name: SESSION, hidden: true }));
  const table = await screen.findByRole("table", { name: "The session's components" });
  const link = await within(table).findByRole("link", { name: "Open in canvas" });
  const destination = new URL(link.getAttribute("href")!, window.location.origin);
  expect(destination.pathname).toBe(`/sessions/${SESSION}`);
  expect(destination.searchParams.get("focus")).toBe("checkpointer");
});

test("Open canvas from a shared analysis YAML file opens its component with the analysis catalog", async () => {
  const { sent } = renderAt(`/configs/${SHARED}`, (url) => {
    if (url.pathname === `/api/v1/configs/${SHARED}`) return json(config("shared", 10));
    if (url.pathname === "/api/v1/config-graph") return json({
      files: [{ path: SESSION, kind: "session", session_type: "analysis" }],
      references: [{ source: SESSION, target: SHARED, relation: "includes" }],
    });
    return undefined;
  });

  fireEvent.click(await screen.findByRole("link", { name: "Open canvas" }));
  expect(await screen.findByRole("figure", { name: "Component canvas" })).toBeTruthy();
  expect((screen.getByLabelText("Component catalog") as HTMLSelectElement).value).toBe("analysis");
  expect(sent.some(({ url }) => url.pathname.endsWith("/execution-graph"))).toBe(false);
});

test("a shared YAML file opens as one canvas of its components, each chosen from the list with its form beside it", async () => {
  const data = config("shared", 10);
  const { sent } = renderAt(`/sessions/${SHARED}`, (url) => {
    if (url.pathname === `/api/v1/configs/${SHARED}`) return json({
      ...data,
      components: [...data.components, { instance: "checkpointer#extra", component: "checkpointer", path: ["checkpointer#extra"] }],
      session: { ...data.session, entries: [
        ...data.session.entries,
        { key: "checkpointer#extra", node: mapping({ checkpoint_every: scalar("40", "int") }) },
      ] },
    });
    if (url.pathname === "/api/v1/config-graph") return json({ files: [], references: [] });
    return undefined;
  });

  expect(await screen.findByRole("figure", { name: "Component canvas" })).toBeTruthy();
  const list = screen.getByLabelText("Components in this file");
  expect(within(list).getAllByText("checkpointer").length).toBeGreaterThan(0);
  expect(within(list).getByText("checkpointer#extra")).toBeTruthy();
  // Zoomed out, nothing chosen: the form's place says how to fill it.
  expect(screen.queryByLabelText(/^Form of /)).toBeNull();
  expect(within(screen.getByLabelText("Form")).getByText(/Choose a component/)).toBeTruthy();
  fireEvent.click(within(list).getByText("checkpointer#extra"));
  expect((await screen.findByLabelText("checkpointer#extra.checkpoint_every") as HTMLInputElement).value).toBe("40");
  // The chosen one is marked on the canvas too.
  const canvas = screen.getByRole("figure", { name: "Component canvas" });
  await waitFor(() => expect(within(canvas).getByRole("button", { name: "Open checkpointer#extra" }).getAttribute("aria-current")).toBe("true"));
  expect(within(canvas).getByRole("button", { name: "Open checkpointer" }).getAttribute("aria-current")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hide the form" }));
  expect(screen.queryByLabelText("Form of checkpointer#extra")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show the form" }));
  expect(screen.getByLabelText("Form of checkpointer#extra")).toBeTruthy();
  expect(sent.some(({ url }) => url.pathname.endsWith("/execution-graph"))).toBe(false);
});

test("a shared component edit is saved though a session using it does not check for a reason of its own, and says which", async () => {
  localStorage.setItem(AUTO_SAVE_KEY, "true");
  let disk = config("original", 10);
  const { sent } = renderAt(`/components/checkpointer/${SHARED}`, (url) => {
    if (url.pathname === `/api/v1/configs/${SHARED}`) return json(disk);
    if (url.pathname === "/api/v1/configs/resolve") return json(disk);
    // The component checks; a session taking it has a problem that is its own.
    if (url.pathname === "/api/v1/shared-component-edits/plan") {
      return json({ saveable: false, writable: true, problems: [], would_write: { path: SHARED, text: "" },
        checks: [{ session: "configs/a.yaml", problems: [] }, { session: "configs/b.yaml", problems: ["timer: call_every must be a positive integer"] }] });
    }
    if (url.pathname === "/api/v1/shared-component-edits") {
      disk = config("saved", 12, true);
      return json({ path: SHARED, sha256: disk.sha256, version: "v1", history_problem: null });
    }
    return undefined;
  });
  const field = await screen.findByLabelText("checkpointer.checkpoint_every", { exact: true });
  fireEvent.change(field, { target: { value: "12" } });

  await screen.findByText(/^Saved/, { selector: '[role="status"]' }, { timeout: 4000 });
  const [save] = sent.filter(({ url, method }) => method === "POST" && url.pathname === "/api/v1/shared-component-edits");
  expect(save!.body).toMatchObject({ allow_invalid_sessions: true });
  expect((await screen.findByLabelText("Saved with problems")).textContent).toBe(
    "Saved. A session using it does not check (fix it before launching): configs/b.yaml");
  expect(screen.queryByLabelText("Why it is not saved")).toBeNull();
});

test("a shared component that does not check itself is not saved, and the page says why where the save is", async () => {
  localStorage.setItem(AUTO_SAVE_KEY, "true");
  const disk = config("original", 10);
  const { sent } = renderAt(`/components/checkpointer/${SHARED}`, (url) => {
    if (url.pathname === `/api/v1/configs/${SHARED}`) return json(disk);
    if (url.pathname === "/api/v1/configs/resolve") return json(disk);
    if (url.pathname === "/api/v1/shared-component-edits/plan") {
      return json({ saveable: false, writable: false, checks: [], would_write: { path: SHARED, text: "" },
        problems: [{ message: "Invalid checkpointer config: checkpoint_every must be a positive integer; got 0", kind: "invalid_value", location: null }] });
    }
    return undefined;
  });
  const field = await screen.findByLabelText("checkpointer.checkpoint_every", { exact: true });
  fireEvent.change(field, { target: { value: "0" } });

  const why = await screen.findByLabelText("Why it is not saved", {}, { timeout: 4000 });
  expect(why.textContent).toContain("Not saved: checkpointer does not check");
  expect(why.textContent).toContain("checkpoint_every must be a positive integer; got 0");
  expect(sent.filter(({ url, method }) => method === "POST" && url.pathname === "/api/v1/shared-component-edits")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Save component" }).hasAttribute("disabled")).toBe(true);
});
