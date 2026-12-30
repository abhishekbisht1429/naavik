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
    entry("scheduler.builtin.gpus", { is_set: true, value: [0, 1] }),
    entry("data_preparation_runs_on", { is_set: true, value: "login_node" }),
    entry("shell_commands_before", { editable: false, is_set: true, value: { everything: ["module load x"] }, reason: "These commands run on the host.",
      example: "shell_commands_before: {}" }),
    entry("python_environment", { editable: false, reason: "It names programs.", example: "python_environment: {}", command: "naavik show-site-interpreter --host box" }),
  ],
};
const PROJECT: Model<"SettingsView"> = { ...HOST, file: "/repo/naavik-project.yaml", entries: [entry("code_to_run")] };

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
  const body = { expected_sha256: "s1", changes: [{ path: "scheduler.builtin.gpus", value: 4, remove: false }], make_default: false };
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
    expected_sha256: "s1", changes: [{ path: "scheduler.builtin.gpus", value: null, remove: true }], make_default: true }));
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
  fireEvent.change(await screen.findByLabelText("Code to run"), { target: { value: "working_tree" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted).toEqual([{ path: "/api/v1/project-settings/plan",
    body: { expected_sha256: "s1", changes: [{ path: "code_to_run", value: { working_tree: {} }, remove: false }] } }]));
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
    ["scheduler.builtin.gpus", "all"], ["scheduler.builtin.gpus", 4], ["scheduler.builtin.gpus", [0, 2]], ["scheduler.builtin.gpus", []], ["scheduler.slurm.max_array_size", 1000],
    ["data_preparation_runs_on", { compute_node: { walltime: "01:00:00", cpus: 4, memory: "16G" } }], ["data_preparation_runs_on", "login_node"],
    ["python_environment.venv.build_on", { compute_node: {} }], ["code_to_run", { commit: { ref: "HEAD", transfer: "git_bundle" } }], ["dataset_delivery", { default: "copy_from_here" }],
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

test("the structured fields show the effective defaults without adding overrides", async () => {
  renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json({ ...HOST, entries: [
      entry("code_to_run", { default: { commit: { ref: "HEAD" } } }),
      entry("confirm_uploads_over", { default: "20G" }),
      entry("data_preparation_runs_on", { default: { compute_node: { walltime: "01:00:00", cpus: 4 } } }),
      entry("dataset_delivery", { unset_means: "not managed" }),
    ] }),
  });
  const placeholder = async (label: string) => (await screen.findByLabelText<HTMLInputElement>(label, { selector: "input, textarea" })).placeholder;
  expect(await placeholder("Code to run")).toBe('{"commit":{"ref":"HEAD"}}');
  expect(await placeholder("Confirm uploads over: amount")).toBe("20");
  expect(screen.getByRole("combobox", { name: "Confirm uploads over: unit" })).toHaveProperty("value", "GiB");
  expect(screen.getByRole("combobox", { name: "Prepare data on" })).toHaveProperty("value", "Use default (compute node)");
  const allocation = within(screen.getByRole("group", { name: "Prepare data on allocation" }));
  expect(allocation.getByText("Default: 01:00:00")).toBeTruthy();
  expect(allocation.getByLabelText("CPU cores")).toHaveProperty("placeholder", "4");
  // Legacy delivery not set: its rules are folded away until asked for.
  expect(screen.queryByLabelText("Default delivery")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show the rules" }));
  expect(await placeholder("Default delivery")).toBe("Unmanaged");
  expect(screen.getByRole("button", { name: "Review the change" })).toHaveProperty("disabled", true);
});

test("a compute placement uses the mission resource controls and writes only the chosen allocation", async () => {
  const posted = renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json(HOST),
    [`POST ${HOST_PATH}/plan`]: () => json({ file: HOST.file, sha256: "s1", diff: "x" }),
  });
  const place = await screen.findByRole("combobox", { name: "Prepare data on" });
  expect(screen.queryByRole("group", { name: "Prepare data on allocation" })).toBeNull();
  fireEvent.click(place);
  fireEvent.click(await screen.findByRole("option", { name: "Compute node", hidden: true }));
  const allocation = within(screen.getByRole("group", { name: "Prepare data on allocation" }));
  fireEvent.click(allocation.getByRole("button", { name: "Time limit: 4 h" }));
  fireEvent.change(allocation.getByLabelText("CPU cores"), { target: { value: "8" } });
  fireEvent.change(allocation.getByLabelText("Memory: amount"), { target: { value: "32" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted[0]?.body).toMatchObject({
    changes: [{ path: "data_preparation_runs_on", value: { compute_node: { walltime: "04:00:00", cpus: 8, memory: "32G" } }, remove: false }],
  }));
});

test("dataset rules and a byte threshold are edited without typing YAML", async () => {
  const posted = renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json({ ...HOST, entries: [
      entry("dataset_delivery", { is_set: true, value: { imagenet: "copy_from_here" } }),
      entry("confirm_uploads_over", { is_set: true, value: "1" }),
      entry("datasets", { editable: false, is_set: true, value: { shared: { already_on_host: { root: "/shared" } } } }),
    ] }),
    [`POST ${HOST_PATH}/plan`]: () => json({ file: HOST.file, sha256: "s1", diff: "x" }),
  });
  expect(await screen.findByRole("combobox", { name: "Default delivery" })).toHaveProperty("placeholder", "Download on host (implicit)");
  expect(screen.getByRole("combobox", { name: "Delivery for dataset 1" })).toHaveProperty("value", "Copy from here");
  // Named datasets first, then the legacy rules (shown: they are set), then uploads apart.
  const panels = screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
  expect(panels.filter((name) => ["Named datasets", "Legacy delivery", "Uploads"].includes(name ?? "")))
    .toEqual(["Named datasets", "Legacy delivery", "Uploads"]);
  expect(within(screen.getByRole("region", { name: "Named datasets" })).getByRole("button", { name: /Its entries/ })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Uploads" })).getByLabelText("Confirm uploads over: amount")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add dataset rule" }));
  expect(screen.getByRole("button", { name: "Review the change" })).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("Dataset 2"), { target: { value: "flowers" } });
  fireEvent.change(screen.getByLabelText("Confirm uploads over: amount"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted[0]?.body).toMatchObject({
    changes: [
      { path: "dataset_delivery", value: { imagenet: "copy_from_here", flowers: "already_on_host" } },
      { path: "confirm_uploads_over", value: "0" },
    ],
  }));
});

test("upload streams shows its default and is saved as a whole number", async () => {
  const posted = renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json({ ...HOST, entries: [entry("upload_streams", { default: 4 })] }),
    [`POST ${HOST_PATH}/plan`]: () => json({ file: HOST.file, sha256: "s1", diff: "x" }),
  });
  const streams = await screen.findByLabelText<HTMLInputElement>("Upload streams", { selector: "input" });
  expect(streams.placeholder).toBe("4");
  fireEvent.change(streams, { target: { value: "8" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted[0]?.body).toMatchObject({
    changes: [{ path: "upload_streams", value: 8, remove: false }],
  }));
});

const EDITABLE_HOST: Model<"SettingsView"> = {
  ...HOST,
  entries: [
    entry("python_environment", { is_set: true, value: { venv: { directory: "/d/e", base_python: "uv", build_on: "login_node" } },
      command: "naavik show-site-interpreter --host box" }),
    entry("paths", { is_set: true, value: { imagenet: "/data/shared/imagenet" } }),
    entry("datasets", { is_set: true, value: { places: { already_on_host: { root: "/data/shared/places" } } } }),
  ],
};

test("the Python environment is chosen by kind, its build location kept, and saved as the core takes it", async () => {
  const posted = renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json(EDITABLE_HOST),
    [`POST ${HOST_PATH}/plan`]: () => json({ file: HOST.file, sha256: "s1", diff: "x" }),
  });
  const environment = within(await screen.findByRole("group", { name: "Python environment" }));
  expect(environment.getByLabelText<HTMLInputElement>("Directory to build environments in").value).toBe("/d/e");
  expect(environment.getByText(/Missions already launched keep the environment/)).toBeTruthy();
  fireEvent.click(environment.getByRole("combobox", { name: "Python environment" }));
  fireEvent.click(await screen.findByRole("option", { name: "Built by naavik with conda", hidden: true }));
  fireEvent.change(environment.getByLabelText("Conda executable"), { target: { value: "/opt/conda/bin/conda" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted[0]?.body).toEqual({ expected_sha256: "s1", make_default: false, changes: [{
    path: "python_environment", remove: false,
    value: { conda: { directory: "/d/e", conda_executable: "/opt/conda/bin/conda", build_on: "login_node" } } }] }));
});

test("a built environment's torch build is set and cleared; an existing one has none", async () => {
  const posted = renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json({ ...HOST, entries: [
      entry("python_environment", { is_set: true, value: { conda: { directory: "/d/e", torch_build: "cu126" } } })] }),
    [`POST ${HOST_PATH}/plan`]: () => json({ file: HOST.file, sha256: "s1", diff: "x" }),
  });
  const environment = within(await screen.findByRole("group", { name: "Python environment" }));
  const build = environment.getByLabelText<HTMLInputElement>("Torch build");
  expect(build.value).toBe("cu126");
  fireEvent.change(build, { target: { value: "cu130" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted[0]?.body).toMatchObject({ changes: [{
    path: "python_environment", value: { conda: { directory: "/d/e", torch_build: "cu130" } } }] }));
  fireEvent.click(environment.getByRole("combobox", { name: "Python environment" }));
  fireEvent.click(await screen.findByRole("option", { name: "An existing environment", hidden: true }));
  expect(environment.queryByLabelText("Torch build")).toBeNull();
});

test("an existing environment needs its absolute path", async () => {
  renderAt("/hosts/box/settings", { [`GET ${HOST_PATH}`]: () => json(EDITABLE_HOST) });
  const environment = within(await screen.findByRole("group", { name: "Python environment" }));
  fireEvent.click(environment.getByRole("combobox", { name: "Python environment" }));
  fireEvent.click(await screen.findByRole("option", { name: "An existing environment", hidden: true }));
  fireEvent.change(environment.getByLabelText("Its path on the host"), { target: { value: "envs/training" } });
  expect(environment.getByText("enter the environment's absolute path")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review the change" }).disabled).toBe(true);
});

test("named paths and datasets already on the host are rows of a name and a path", async () => {
  const posted = renderAt("/hosts/box/settings", {
    [`GET ${HOST_PATH}`]: () => json(EDITABLE_HOST),
    [`POST ${HOST_PATH}/plan`]: () => json({ file: HOST.file, sha256: "s1", diff: "x" }),
  });
  const paths = within(await screen.findByRole("group", { name: "Named paths" }));
  fireEvent.click(paths.getByRole("button", { name: "Add path" }));
  fireEvent.change(paths.getByLabelText("Path 2: name"), { target: { value: "places" } });
  fireEvent.change(paths.getByLabelText("Path 2: path on the host"), { target: { value: "scratch/places" } });
  expect(paths.getByText("each path is absolute on the host (starts with /)")).toBeTruthy();
  fireEvent.change(paths.getByLabelText("Path 2: path on the host"), { target: { value: "/scratch/places" } });
  const datasets = within(screen.getByRole("group", { name: "Named datasets" }));
  fireEvent.change(datasets.getByLabelText("Dataset 1: where it is on the host"), { target: { value: "/scratch/places" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the change" }));
  await waitFor(() => expect(posted[0]?.body).toEqual({ expected_sha256: "s1", make_default: false, changes: [
    { path: "paths", remove: false, value: { imagenet: "/data/shared/imagenet", places: "/scratch/places" } },
    { path: "datasets", remove: false, value: { places: { already_on_host: { root: "/scratch/places" } } } },
  ] }));
});

test("named datasets delivered another way stay changed by hand", async () => {
  renderAt("/hosts/box/settings", { [`GET ${HOST_PATH}`]: () => json({ ...EDITABLE_HOST, entries: [
    entry("datasets", { editable: false, is_set: true, value: { places: { download_on_host: { root: "/d/p" } } },
      reason: "A dataset copied, downloaded or prepared here decides where on the host data is written.", example: "datasets: {}" }),
  ] }) });
  const panel = within(await screen.findByRole("region", { name: "Named datasets" }));
  expect(panel.getByText("Its entries, changed by hand")).toBeTruthy();
  expect(panel.queryByRole("group", { name: "Named datasets" })).toBeNull();
});
