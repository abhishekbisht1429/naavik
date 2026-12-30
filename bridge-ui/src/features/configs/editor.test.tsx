/** The config editor against a fake bridge: a session file opened, edited
 * through its form (typed from the component's schema), checked as launch
 * would, and saved; what the bridge refuses shown where it is. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const FILE = "configs/base.yaml";
const base = (file = FILE) => ({ kind: "base", file, override: null });
const scalar = (text: string, tag: string, origin: unknown = base()) => ({ kind: "scalar", text, tag, origin });

function session(lr: { text: string; origin?: unknown } = { text: "3e-4" }) {
  return {
    kind: "mapping",
    entries: [
      {
        key: "session_config",
        node: { kind: "mapping", entries: [{ key: "components_package", node: scalar("my_project.components", "str") }, { key: "rng_seed", node: scalar("0", "int", base("configs/model.yaml")) }] },
      },
      {
        key: "optimizer",
        node: { kind: "mapping", entries: [{ key: "lr", node: scalar(lr.text, "float", lr.origin ?? base()) }, { key: "mode", node: scalar("fast", "str") }] },
      },
    ],
  };
}

const COMPONENTS = [{ instance: "optimizer", component: "optimizer", path: ["optimizer"] }];
const VIEW = {
  path: FILE,
  sha256: "s1",
  text: "",
  sources: [
    { path: FILE, sha256: "s1", included_by: null },
    { path: "configs/model.yaml", sha256: "s2", included_by: FILE },
  ],
  session: session(),
  components: COMPONENTS,
  problems: [],
};
const CATALOG = [
  {
    name: "optimizer", kind: "resource", implementation: "x.Optimizer", session_types: ["training"], summary: null,
    description: null, dependencies: [], reads: [], writes: [], activates: [], singleton: false, rank_zero_only: false,
    deprecated: null,
    config_schema: {
      type: "object",
      properties: {
        lr: { type: "number", default: 0.001, description: "the step size" },
        mode: { enum: ["fast", "slow"] },
        warmup: { type: "integer", default: 100 },
        beta: { type: "number" },
        dampening: { type: "number" },
      },
      required: ["beta"],
    },
  },
];

type Answer = (url: URL, sent: Sent) => Response | undefined;

function renderAt(path: string, answer: Answer = () => undefined) {
  // The test's own answers first, then the file, its catalog and the bridge.
  const bridge = fakeBridge((url, sent) => {
    const given = answer(url, sent);
    if (given) return given;
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === `/api/v1/configs/${FILE}`) return json(VIEW);
    if (url.pathname === "/api/v1/catalog/components") return json(CATALOG);
    return undefined;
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
  return { router, sent: bridge.sent, asked: bridge.asked };
}

const posted = (sent: ReturnType<typeof renderAt>["sent"], path: string) =>
  sent.filter((request) => request.method === "POST" && request.url.pathname === path);

/** The session an edit makes, as the bridge would resolve it (lr only). */
function resolving(extra: (sent: Sent) => Response | undefined = () => undefined): Answer {
  return (url, sent) => {
    if (url.pathname === "/api/v1/configs/resolve") {
      const body = sent.body as { overrides: { path: string; value?: { text: string } }[] };
      const lr = body.overrides.find((item) => item.path === "optimizer.lr");
      return (
        extra(sent) ??
        json({
          session: session(lr?.value ? { text: lr.value.text, origin: { kind: "override", file: null, override: 0 } } : undefined),
          components: COMPONENTS,
          problems: [],
          conflict: false,
        })
      );
    }
    if (url.pathname === "/api/v1/configs/check") return json({ problems: [], would_do: ["code abc", "on cluster"] });
    return undefined;
  };
}

async function openOptimizer() {
  const outline = await screen.findByLabelText("Outline");
  fireEvent.click(await within(outline).findByText("optimizer"));
  return screen.findByLabelText("Form");
}

test("the session files are listed, each opening the editor", async () => {
  const { router } = renderAt("/configs", (url) =>
    url.pathname === "/api/v1/configs" ? json([{ path: FILE, problem: null }, { path: "configs/broken.yaml", problem: "missing.yaml is not there" }]) : undefined,
  );
  const files = await screen.findByLabelText("Session files");
  expect(await within(files).findByText("missing.yaml is not there")).toBeTruthy();
  fireEvent.click(within(files).getByRole("link", { name: FILE }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/configs/${FILE}`));
  expect(await screen.findByRole("heading", { name: FILE })).toBeTruthy();
});

test("the outline says what is a component and what comes from an include", async () => {
  renderAt(`/configs/${FILE}`);
  const outline = await screen.findByLabelText("Outline");
  expect(await within(outline).findByText("component")).toBeTruthy();
  expect(within(outline).getAllByText("include").length).toBeGreaterThan(0);
  fireEvent.change(within(outline).getByLabelText("Filter the outline"), { target: { value: "optim" } });
  await waitFor(() => expect(within(outline).queryByText("session_config")).toBeNull());
  expect(within(outline).getByText("optimizer")).toBeTruthy();
});

test("a value is edited as its schema types it, and the edit is its overrides", async () => {
  const { sent } = renderAt(`/configs/${FILE}`, resolving());
  const form = await openOptimizer();
  expect(await within(form).findByText("default: 0.001")).toBeTruthy();
  expect(within(form).getByText("the step size")).toBeTruthy();
  expect(within(form).getByLabelText("optimizer.lr is read as float")).toBeTruthy();
  fireEvent.change(within(form).getByLabelText("optimizer.lr"), { target: { value: "1e-3" } });

  const changes = screen.getByLabelText("Changes");
  expect(await within(changes).findByText("optimizer.lr = 1e-3 (float)")).toBeTruthy();
  await waitFor(() => expect(posted(sent, "/api/v1/configs/resolve").length).toBeGreaterThan(0));
  expect(posted(sent, "/api/v1/configs/resolve").at(-1)?.body).toEqual({
    base_file: FILE,
    sources: [
      { path: FILE, sha256: "s1" },
      { path: "configs/model.yaml", sha256: "s2" },
    ],
    overrides: [{ path: "optimizer.lr", value: { text: "1e-3", tag: "float" } }],
  });
  expect(await within(form).findByText("base: 3e-4")).toBeTruthy();
  expect(await within(changes).findByText("launches as it is:", {}, { timeout: 3000 })).toBeTruthy();
  expect(within(changes).getByText("on cluster")).toBeTruthy();

  fireEvent.click(within(changes).getByRole("button", { name: "reset optimizer.lr" }));
  expect(await within(changes).findByText("none yet: the base as it is")).toBeTruthy();
});

test("a field the schema has and the session does not is shown with its default greyed out, and set once typed", async () => {
  renderAt(`/configs/${FILE}`, resolving());
  const form = await openOptimizer();
  const warmup = await within(form).findByLabelText("optimizer.warmup");
  expect(warmup.getAttribute("placeholder")).toBe("100");
  fireEvent.change(warmup, { target: { value: "200" } });
  fireEvent.blur(warmup);
  expect(await within(screen.getByLabelText("Changes")).findByText("optimizer.warmup = 200 (int)")).toBeTruthy();
});

test("a required field not set is marked required; an optional one with no default is offered to add", async () => {
  renderAt(`/configs/${FILE}`, resolving());
  const form = await openOptimizer();
  const beta = await within(form).findByLabelText("optimizer.beta");
  expect(beta.getAttribute("aria-invalid")).toBe("true");
  expect(within(form).getByText("required")).toBeTruthy();
  expect(within(form).getByRole("button", { name: "+ dampening" })).toBeTruthy();
  expect(within(form).queryByRole("button", { name: "+ warmup" })).toBeNull();
});

test("a value the bridge cannot read as its type is shown at its field and cannot launch", async () => {
  renderAt(
    `/configs/${FILE}`,
    resolving(() =>
      json(
        {
          code: "invalid_request",
          message: "overrides[0]: 'fast' reads as str, not float",
          problems: [{ message: "overrides[0]: 'fast' reads as str, not float", kind: "invalid_value", location: { file: null, path: ["optimizer", "lr"] } }],
        },
        422,
      ),
    ),
  );
  const form = await openOptimizer();
  fireEvent.change(await within(form).findByLabelText("optimizer.lr"), { target: { value: "fast" } });
  expect((await within(form).findAllByText("overrides[0]: 'fast' reads as str, not float")).length).toBeGreaterThan(0);
  const changes = screen.getByLabelText("Changes");
  expect(within(changes).getByText("checked once the edit has no problems")).toBeTruthy();
  expect((within(changes).getByRole("button", { name: "Launch" }) as HTMLButtonElement).disabled).toBe(true);
});

test("an edit the compiler refuses lists where, each opening its place", async () => {
  renderAt(`/configs/${FILE}`, (url, sent) =>
    url.pathname === "/api/v1/configs/check"
      ? json({ problems: [{ message: "unknown mode", kind: "invalid_value", location: { file: FILE, path: ["optimizer", "mode"] } }], would_do: [] })
      : resolving()(url, sent),
  );
  const form = await openOptimizer();
  fireEvent.change(await within(form).findByLabelText("optimizer.lr"), { target: { value: "0.5" } });
  const problems = await within(screen.getByLabelText("Changes")).findByLabelText("Problems", {}, { timeout: 3000 });
  fireEvent.click(within(problems).getByRole("button", { name: "optimizer.mode" }));
  expect(await within(screen.getByLabelText("Form")).findByLabelText("optimizer.mode")).toBeTruthy();
});

/** Changes optimizer.lr to 0.5 and waits until the edit can be saved. */
async function editedAndReady() {
  const form = await openOptimizer();
  fireEvent.change(await within(form).findByLabelText("optimizer.lr"), { target: { value: "0.5" } });
  const changes = screen.getByLabelText("Changes");
  await within(changes).findByText("optimizer.lr = 0.5 (float)");
  await waitFor(() => expect((within(changes).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false));
  return changes;
}

type SaveBody = { target: string; expected_sha256: string | null; edit: { overrides: unknown[] } };

test("an edit is saved as a copy, and saving the copy again replaces it", async () => {
  let saves = 0;
  const { sent } = renderAt(`/configs/${FILE}`, (url, request) =>
    url.pathname === "/api/v1/configs" && request.method === "POST"
      ? json({ path: "configs/base-edited.yaml", sha256: `copy-${++saves}` }, 201) : resolving()(url, request),
  );
  const changes = await editedAndReady();
  fireEvent.click(within(changes).getByRole("button", { name: "Save copy" }));
  expect(await within(changes).findByRole("link", { name: "configs/base-edited.yaml" })).toBeTruthy();
  fireEvent.click(within(changes).getByRole("button", { name: "Save copy" }));
  await waitFor(() => expect(posted(sent, "/api/v1/configs")).toHaveLength(2));
  const [first, second] = posted(sent, "/api/v1/configs").map((request) => request.body as SaveBody) as [SaveBody, SaveBody];
  expect(first.target).toBe("configs/base-edited.yaml");
  expect(first.expected_sha256).toBeNull();
  expect(first.edit.overrides).toEqual([{ path: "optimizer.lr", value: { text: "0.5", tag: "float" } }]);
  // The copy as the first save wrote it: replaced, not refused as a file that exists.
  expect(second.expected_sha256).toBe("copy-1");
});

test("an edit is saved into its own file, which is then read again with no edit left", async () => {
  const { sent } = renderAt(`/configs/${FILE}`, (url, request) =>
    url.pathname === "/api/v1/configs" && request.method === "POST" ? json({ path: FILE, sha256: "s9" }, 201) : resolving()(url, request),
  );
  const changes = await editedAndReady();
  const reads = () => sent.filter((request) => request.method === "GET" && request.url.pathname === `/api/v1/configs/${FILE}`).length;
  const before = reads();
  fireEvent.click(within(changes).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  const saved = posted(sent, "/api/v1/configs")[0]?.body as SaveBody;
  expect(saved.target).toBe(FILE);
  expect(saved.expected_sha256).toBe("s1");
  expect(await within(changes).findByText("none yet: the base as it is")).toBeTruthy();
});

test("a base that changed since it was opened is read again, the edit kept", async () => {
  const { asked } = renderAt(`/configs/${FILE}`, resolving(() => json({ session: session(), components: COMPONENTS, problems: [{ message: "configs/base.yaml changed", kind: "conflict", location: { file: FILE, path: [] } }], conflict: true })));
  const form = await openOptimizer();
  fireEvent.change(await within(form).findByLabelText("optimizer.lr"), { target: { value: "0.5" } });
  fireEvent.click(await screen.findByRole("button", { name: "Read again" }));
  await waitFor(() => expect(asked.filter((url) => url.pathname === `/api/v1/configs/${FILE}`).length).toBe(2));
  expect(within(screen.getByLabelText("Changes")).getByText("optimizer.lr = 0.5 (float)")).toBeTruthy();
});

test("a component written with an empty entry offers its schema's fields", async () => {
  const empty = { ...VIEW, session: { kind: "mapping", entries: [{ key: "optimizer", node: scalar("null", "null") }] } };
  renderAt(`/configs/${FILE}`, (url, sent) => (url.pathname === `/api/v1/configs/${FILE}` ? json(empty) : resolving()(url, sent)));
  const form = await openOptimizer();
  const warmup = await within(form).findByLabelText("optimizer.warmup");
  expect(warmup.getAttribute("placeholder")).toBe("100");
  fireEvent.change(warmup, { target: { value: "200" } });
  fireEvent.blur(warmup);
  expect(await within(screen.getByLabelText("Changes")).findByText("optimizer.warmup = 200 (int)")).toBeTruthy();
});

const ROLES = [{ name: "data_manager", kind: "resource", description: null, deprecated: null }];
const WIRED_CATALOG = [
  { ...CATALOG[0], origin: "project", name: "evaluator", kind: "hook", group: "hooks", dependencies: [{ name: "data_manager", kind: "resource", local: false, description: null }], config_schema: { type: "object" } },
  { ...CATALOG[0], origin: "project", name: "data_manager", group: "resources", config_schema: { type: "object" } },
  { ...CATALOG[0], origin: "project", name: "fast_loader", group: "resources", summary: "loads fast", config_schema: { type: "object" } },
  { ...CATALOG[0], origin: "project", group: "resources" },
];
const WIRED = {
  ...VIEW,
  session: {
    kind: "mapping",
    entries: [
      { key: "data_manager#train", node: { kind: "mapping", entries: [] } },
      { key: "data_manager#validation", node: { kind: "mapping", entries: [] } },
      { key: "evaluator", node: { kind: "mapping", entries: [{ key: "every", node: scalar("100", "int") }] } },
    ],
  },
  components: [
    { instance: "data_manager#train", component: "data_manager", path: ["data_manager#train"] },
    { instance: "data_manager#validation", component: "data_manager", path: ["data_manager#validation"] },
    { instance: "evaluator", component: "evaluator", path: ["evaluator"] },
  ],
};

function wired(more: Answer = () => undefined): Answer {
  return (url, sent) => {
    if (url.pathname === `/api/v1/configs/${FILE}`) return json(WIRED);
    if (url.pathname === "/api/v1/catalog/components") return json(WIRED_CATALOG);
    if (url.pathname === "/api/v1/catalog/roles") return json(ROLES);
    if (url.pathname === "/api/v1/configs/resolve") return json({ session: WIRED.session, components: WIRED.components, problems: [], conflict: false });
    if (url.pathname === "/api/v1/configs/check") return json({ problems: [], would_do: [] });
    return more(url, sent);
  };
}

async function pick(label: string, option: string) {
  fireEvent.click(await screen.findByRole("combobox", { name: label }));
  // The dropdown's options, while it opens (its transition: not visible yet).
  fireEvent.click(await screen.findByRole("option", { name: option, hidden: true }));
}

test("a dependency is wired to an instance the session has of its component", async () => {
  renderAt(`/configs/${FILE}`, wired());
  const outline = await screen.findByLabelText("Outline");
  fireEvent.click(await within(outline).findByText("evaluator"));
  const select = await screen.findByRole("combobox", { name: "evaluator.dependency_bindings.data_manager" });
  fireEvent.click(select);
  const offered = document.getElementById(select.getAttribute("aria-controls") ?? "") as HTMLElement;
  await waitFor(() => expect(within(offered).queryAllByRole("option", { hidden: true }).length).toBeGreaterThan(0));
  // Only the session's instances of the component it names.
  expect(within(offered).getAllByRole("option", { hidden: true }).map((option) => option.textContent)).toEqual([
    "Automatic",
    "data_manager#train",
    "data_manager#validation",
  ]);
  fireEvent.click(within(offered).getByRole("option", { name: "data_manager#validation", hidden: true }));
  expect(
    await within(screen.getByLabelText("Changes")).findByText("evaluator.dependency_bindings.data_manager = data_manager#validation (str)"),
  ).toBeTruthy();
});

test("the fields page has a component's dependencies, and opens the canvas", async () => {
  renderAt(`/configs/${FILE}`, wired());
  fireEvent.click(await within(await screen.findByLabelText("Outline")).findByText("evaluator"));
  expect(await screen.findByText("Dependencies")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open canvas" }).getAttribute("href")).toContain(`/sessions/${FILE}`);
});

test("a role is bound, for the session, to a component of its kind", async () => {
  renderAt(`/configs/${FILE}`, wired());
  await pick("role_bindings.data_manager", "fast_loader");
  expect(await within(screen.getByLabelText("Changes")).findByText("role_bindings.data_manager = fast_loader (str)")).toBeTruthy();
});

test("a component is added from the catalog, named by a suffix the framework accepts", async () => {
  renderAt(`/configs/${FILE}`, wired());
  const add = await screen.findByRole("button", { name: "Add component" });
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(add);
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("tab", { name: "Resources" }));
  fireEvent.change(within(dialog).getByLabelText("Search components"), { target: { value: "fast" } });
  expect(within(dialog).queryByRole("button", { name: "data_manager" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "fast_loader" }));
  // Its own name is free: no suffix suggested.
  const suffix = within(dialog).getByLabelText("Instance suffix");
  expect(suffix).toHaveProperty("value", "");
  const insert = within(dialog).getByRole("button", { name: "Insert" }) as HTMLButtonElement;
  fireEvent.change(suffix, { target: { value: "imported" } });
  expect(within(dialog).getByText(/reserved for what import_components brings in/)).toBeTruthy();
  expect(insert.disabled).toBe(true);
  fireEvent.change(suffix, { target: { value: "for-train" } });
  expect(within(dialog).getByText("letters, digits or underscores only")).toBeTruthy();
  fireEvent.change(suffix, { target: { value: "train" } });
  expect(within(dialog).getByLabelText("Instance name").textContent).toBe("Added as fast_loader#train");
  expect(within(dialog).getByText("goes at the top level (the session has no resources: group)")).toBeTruthy();
  fireEvent.click(insert);
  expect(await within(screen.getByLabelText("Changes")).findByText("fast_loader#train = {}")).toBeTruthy();
});

test("a component is added under its group when the session lists that group, never under a name it has", async () => {
  const grouped = { ...WIRED, session: { kind: "mapping", entries: [...WIRED.session.entries, { key: "hooks", node: { kind: "mapping", entries: [] } }] } };
  renderAt(`/configs/${FILE}`, (url, sent) => (url.pathname === `/api/v1/configs/${FILE}` ? json(grouped) : wired()(url, sent)));
  const add = await screen.findByRole("button", { name: "Add component" });
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(add);
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "evaluator" }));
  // Its own name is taken: the first free number is suggested.
  const suffix = within(dialog).getByLabelText("Instance suffix");
  expect(suffix).toHaveProperty("value", "2");
  fireEvent.change(suffix, { target: { value: "" } });
  expect(within(dialog).getByText("the session has a component by this name")).toBeTruthy();
  fireEvent.change(suffix, { target: { value: "2" } });
  expect(within(dialog).getByText("goes under hooks:, as the session lists its hooks there")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Insert" }));
  expect(await within(screen.getByLabelText("Changes")).findByText("hooks.evaluator#2 = {}")).toBeTruthy();
});

test("the session edited as YAML becomes the edit's overrides", async () => {
  const { sent } = renderAt(`/configs/${FILE}`, (url, request) =>
    url.pathname === "/api/v1/configs/overrides"
      ? json({ overrides: [{ component: null, path: "optimizer.lr", value: { text: "1.0e-3", tag: "float" }, value_yaml: null, remove: false }] })
      : resolving()(url, request),
  );
  fireEvent.click(await screen.findByRole("radio", { name: "YAML" }));
  const editor = await screen.findByLabelText("The session as YAML");
  expect(editor.textContent).toContain("lr: 3e-4");
  const { EditorView } = await import("codemirror");
  const view = EditorView.findFromDOM(editor)!;
  const text = view.state.doc.toString();
  view.dispatch({ changes: { from: 0, to: text.length, insert: text.replace("lr: 3e-4", "lr: 1.0e-3") }, userEvent: "input" });
  fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
  expect(await within(screen.getByLabelText("Changes")).findByText("optimizer.lr = 1.0e-3 (float)")).toBeTruthy();
  const asked = posted(sent, "/api/v1/configs/overrides")[0]?.body as { yaml: string; edit: { base_file: string } };
  expect(asked.yaml).toContain("lr: 1.0e-3");
  expect(asked.edit.base_file).toBe(FILE);
});

test("optional built-ins are offered where installed, shown greyed where not, and other session types' components are told", async () => {
  const datasets = "naavik.components.builtin.datasets";
  const optional = [
    { name: "cifar10", kind: "resource", group: "resources", summary: "CIFAR-10 images", module: datasets, extra: "vision", unavailable: null,
      entry: { ...CATALOG[0], name: "cifar10", origin: "framework", group: "resources", summary: "CIFAR-10 images", config_schema: { type: "object" } } },
    { name: "imagenet", kind: "resource", group: "resources", summary: "ImageNet folders", module: datasets, extra: "vision", entry: null,
      unavailable: `${datasets} cannot be imported here (No module named 'torchvision'); pip install naavik[vision]` },
  ];
  const answer = wired((url) => (url.pathname === "/api/v1/catalog/optional-components" ? json(optional) : undefined));
  renderAt(`/configs/${FILE}`, (url, sent) =>
    url.pathname === "/api/v1/catalog/components" && url.searchParams.get("session_type") === "analysis"
      ? json([...WIRED_CATALOG, { ...CATALOG[0], origin: "project", name: "probe_metric", group: "resources" }])
      : answer(url, sent));
  const add = await screen.findByRole("button", { name: "Add component" });
  await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(add);
  const dialog = await screen.findByRole("dialog");
  // The project's: one of its components is for analysis sessions, so not offered in this training one.
  expect((await within(dialog).findByLabelText("Components of the other session type")).textContent)
    .toBe("1 project component is for analysis sessions only, so not offered here: probe_metric");
  fireEvent.click(within(dialog).getByText("Naavik"));
  fireEvent.click(within(dialog).getByRole("tab", { name: "Resources" }));
  // Installed: offered as any built-in. Not installed: shown, not offered, saying what to install.
  expect(await within(dialog).findByRole("button", { name: "cifar10" })).toBeTruthy();
  const greyed = within(dialog).getByLabelText("imagenet (needs naavik[vision])");
  expect(greyed.getAttribute("aria-disabled")).toBe("true");
  expect(within(dialog).queryByRole("button", { name: /imagenet/ })).toBeNull();
});

test("a component a shared file gives is read-only here: the canvas edits the shared file, or copies it", async () => {
  renderAt(`/configs/${FILE}`, (url) => (url.pathname === `/api/v1/configs/${FILE}`
    ? json({ ...VIEW, shared: { optimizer: ["configs/model.yaml"] } }) : undefined));
  const form = await openOptimizer();
  expect(within(form).getByLabelText("optimizer.lr").matches(":disabled")).toBe(true);
  expect(screen.getByRole("link", { name: "Open optimizer on the canvas" }).getAttribute("href")).toBe(`/sessions/${FILE}?focus=optimizer`);
});
