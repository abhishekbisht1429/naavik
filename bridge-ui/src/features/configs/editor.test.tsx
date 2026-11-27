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
      },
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

test("a field the schema has and the session does not is offered with its default", async () => {
  renderAt(`/configs/${FILE}`, resolving());
  const form = await openOptimizer();
  fireEvent.click(await within(form).findByRole("button", { name: "+ warmup" }));
  expect(await within(screen.getByLabelText("Changes")).findByText("optimizer.warmup = 100 (int)")).toBeTruthy();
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

test("an edit is saved as a new session file", async () => {
  const { sent } = renderAt(`/configs/${FILE}`, (url, request) =>
    url.pathname === "/api/v1/configs" && request.method === "POST" ? json({ path: "configs/base-edited.yaml", sha256: "n" }, 201) : resolving()(url, request),
  );
  const form = await openOptimizer();
  fireEvent.change(await within(form).findByLabelText("optimizer.lr"), { target: { value: "0.5" } });
  const changes = screen.getByLabelText("Changes");
  await within(changes).findByText("optimizer.lr = 0.5 (float)");
  await waitFor(() => expect((within(changes).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(within(changes).getByRole("button", { name: "Save" }));
  expect(await within(changes).findByRole("link", { name: "configs/base-edited.yaml" })).toBeTruthy();
  const saved = posted(sent, "/api/v1/configs")[0]?.body as { target: string; edit: { overrides: unknown[] } };
  expect(saved.target).toBe("configs/base-edited.yaml");
  expect(saved.edit.overrides).toEqual([{ path: "optimizer.lr", value: { text: "0.5", tag: "float" } }]);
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
  fireEvent.click(await within(form).findByRole("button", { name: "+ warmup" }));
  expect(await within(screen.getByLabelText("Changes")).findByText("optimizer.warmup = 100 (int)")).toBeTruthy();
});
