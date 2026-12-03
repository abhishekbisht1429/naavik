import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { json } from "../../api/testing";
import { routeTree } from "../../app/router";
import { fieldOf, textOf, valueOf } from "./fields";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const entry = (path: string, more: Partial<Model<"SettingEntryView">> = {}): Model<"SettingEntryView"> => ({
  path, editable: true, is_set: false, value: null, reason: null, example: null, command: null, default: null, unset_means: null, ...more,
});
const HOST: Model<"SettingsView"> = {
  warnings: [], file: "/home/me/.config/naavik/hosts.yaml", sha256: "s1", is_default: false, problem: null,
  entries: [
    entry("scheduler.gpus", { is_set: true, value: [0, 1] }),
    entry("run_code_from", { is_set: true, value: "commit" }),
    entry("shell_commands_before", { editable: false, is_set: true, value: { everything: ["module load x"] }, reason: "These commands run on the host.",
      example: "shell_commands_before: {}" }),
    entry("python_environment", { editable: false, reason: "It names programs.", example: "python_environment: {}", command: "naavik show-site-interpreter --host box" }),
  ],
};
const PROJECT: Model<"SettingsView"> = { ...HOST, file: "/repo/naavik-project.yaml", entries: [entry("quick_run_defaults.per_experiment.gpus")] };

function renderAt(path: string, answers: Record<string, () => Response>) {
  const posted: { path: string; body: unknown }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init);
    const { pathname } = new URL(request.url);
    if (request.method === "POST") posted.push({ path: pathname, body: await request.json() });
    if (pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    return answers[`${request.method} ${pathname}`]?.() ?? json({ items: [], warnings: [], next_cursor: null });
  }) as typeof fetch;
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return posted;
}

const HOST_PATH = "/api/v1/hosts/box/settings";

test("a safe entry is changed after its difference is shown", async () => {
  const posted = renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json(HOST),
    [`POST ${HOST_PATH}/plan`]: () => json({ file: HOST.file, sha256: "s1", diff: "-gpus: [0, 1]\n+gpus: 4\n" }),
    [`POST ${HOST_PATH}`]: () => json({ file: HOST.file, sha256: "s2" }, 201),
  });
  const gpus = await screen.findByLabelText<HTMLInputElement>("GPU pool");
  expect(gpus.value).toBe("[0, 1]");
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review the change" });
  expect(review.disabled).toBe(true);
  fireEvent.change(gpus, { target: { value: "[a]" } });
  expect(screen.getByText("GPU indices are whole numbers")).toBeTruthy();
  expect(review.disabled).toBe(true);
  fireEvent.change(gpus, { target: { value: "4" } });
  expect(await screen.findByLabelText("unsaved changes")).toBeTruthy();
  fireEvent.click(review);
  const body = { expected_sha256: "s1", changes: [{ path: "scheduler.gpus", value: 4, remove: false }], make_default: false };
  const dialog = await screen.findByRole("dialog", { name: "What will change" });
  expect(within(dialog).getByText(/\+gpus: 4/)).toBeTruthy();
  expect(posted).toEqual([{ path: `${HOST_PATH}/plan`, body }]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(posted[1]).toEqual({ path: HOST_PATH, body }));
});

test("an emptied entry is taken out, and the host made the default", async () => {
  const posted = renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json(HOST),
    [`POST ${HOST_PATH}/plan`]: () => json({ file: HOST.file, sha256: "s1", diff: "x" }),
  });
  fireEvent.change(await screen.findByLabelText("GPU pool"), { target: { value: "" } });
  fireEvent.click(screen.getByLabelText("Make it the default host"));
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted[0]?.body).toEqual({
    expected_sha256: "s1", changes: [{ path: "scheduler.gpus", value: null, remove: true }], make_default: true }));
});

test("the other entries are only shown, with how each is changed by hand", async () => {
  let asked = 0;
  renderAt("/hosts/box/settings", { [`GET ${HOST_PATH}`]: () => { asked += 1; return json(HOST); } });
  fireEvent.click(await screen.findByRole("button", { name: /python_environment/ }));
  expect(await screen.findByText("It names programs.")).toBeTruthy();
  expect(screen.getByText("naavik show-site-interpreter --host box")).toBeTruthy();
  expect(screen.getAllByText(HOST.file).length).toBeGreaterThan(0);
  expect(screen.queryByRole("textbox", { name: /shell_commands_before/ })).toBeNull();
  fireEvent.click((await screen.findAllByRole("button", { name: "Check again", hidden: true }))[0]!);
  await waitFor(() => expect(asked).toBe(2));
});

test("a change that is refused says why", async () => {
  renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json({ ...HOST, problem: "gpus is wrong" }),
    [`POST ${HOST_PATH}/plan`]: () => json({ code: "conflict", message: "it has changed since it was read", problems: [] }, 409),
  });
  expect(await screen.findByText("gpus is wrong")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("GPU pool"), { target: { value: "all" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  expect(await screen.findByText("it has changed since it was read")).toBeTruthy();
});

test("the gear at the bottom left shows the project's safe entries", async () => {
  const posted = renderAt("/comparisons", {
    "GET /api/v1/project-settings": () => json(PROJECT),
    "POST /api/v1/project-settings/plan": () => json({ file: PROJECT.file, sha256: "s1", diff: "x" }),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Project settings" }));
  fireEvent.change(await screen.findByLabelText("GPUs per experiment"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted).toEqual([{ path: "/api/v1/project-settings/plan",
    body: { expected_sha256: "s1", changes: [{ path: "quick_run_defaults.per_experiment.gpus", value: 2, remove: false }] } }]));
});

test("a host is added with what it needs, after the addition is shown", async () => {
  const posted = renderAt("/hosts", {
    "POST /api/v1/new-host/plan": () => json({ file: HOST.file, sha256: "s1", diff: "+  gpu:\n" }),
    "POST /api/v1/new-host": () => json({ file: HOST.file, sha256: "s2" }, 201),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Add host" }));
  const review = await screen.findByRole<HTMLButtonElement>("button", { name: "Review the addition" });
  expect(review.disabled).toBe(true);
  for (const [label, value] of [["Name", "gpu"], ["SSH name", "login"], ["Missions directory", "/m"],
                                ["Python environments directory", "/e"], ["Datasets directory", "/d"]] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(review);
  const host = { name: "gpu", ssh: "login", scheduler: "builtin", directories: { missions: "/m", python_environments: "/e", datasets: "/d" },
    python_environment: "uv", max_array_size: null };
  fireEvent.click(within(await screen.findByRole("dialog", { name: "What will change" })).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(posted).toEqual([{ path: "/api/v1/new-host/plan", body: host }, { path: "/api/v1/new-host", body: { host, expected_sha256: "s1" } }]));
});

test("a value is written as its field's text and read back", () => {
  for (const [path, value] of [
    ["scheduler.gpus", "all"], ["scheduler.gpus", 4], ["scheduler.gpus", [0, 2]], ["scheduler.gpus", []], ["scheduler.max_array_size", 1000],
    ["environment_build.allocation", { walltime: "01:00:00", cpus: 4, memory: "16G" }], ["dataset_delivery", { default: "copy_from_here" }],
    ["confirm_uploads_over", "20G"], ["something.new", { a: [1, true] }],
  ] as const) {
    const { kind } = fieldOf(path);
    expect(valueOf(kind, textOf(kind, value))).toEqual(value);
  }
  expect(() => valueOf("lines", "a: 1\na: 2")).toThrow("twice");
  expect(() => valueOf("lines", "alone")).toThrow("name: value");
  expect(() => valueOf("integer", "1.5")).toThrow("whole number");
  expect(() => valueOf("json", "{")).toThrow("JSON");
});

test("an empty field shows the value that holds, or what leaving it empty means", async () => {
  renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json({ ...HOST, entries: [
      entry("run_code_from", { default: "commit" }),
      entry("confirm_uploads_over", { default: "20G" }),
      entry("quick_run_defaults.per_experiment.gpus", { default: 0 }),
      entry("environment_build.allocation", { default: { walltime: "01:00:00", cpus: 4 } }),
      entry("quick_run_defaults.max_parallel_experiments", { unset_means: "no limit" }),
    ] }),
  });
  const placeholder = async (label: string) => (await screen.findByLabelText<HTMLInputElement>(label, { selector: "input, textarea" })).placeholder;
  expect(await placeholder("Run code from")).toBe("commit");
  expect(await placeholder("Confirm uploads over")).toBe("20G");
  expect(await placeholder("GPUs per experiment")).toBe("0");
  expect(await placeholder("Environment build's allocation")).toBe("walltime: 01:00:00\ncpus: 4");
  expect(await placeholder("Most experiments at once")).toBe("no limit");
});
