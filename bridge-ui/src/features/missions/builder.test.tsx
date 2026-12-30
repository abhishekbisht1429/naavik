/** The builder for the whole mission: its name and note, jobs added,
 * renamed and removed with their resources and limits, the sessions a
 * recipe runs, the Advanced part (engine options, sections as YAML), and
 * a new mission started from a session picked by name. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import {
  engineOptionsOf,
  jobsOf,
  type Mission,
  recipeSessionsOf,
  withBaseKey,
  withJobAdded,
  withJobKey,
  withJobRemoved,
  withJobRenamed,
  withMissionKey,
  withRecipeSessions,
} from "./draft";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const BASE = "configs/base.yaml";
const DRAFT: Mission = {
  format_version: 1,
  name: "base",
  base: { config_file: BASE },
  jobs: {
    run: { per_experiment: { cpus: 2 }, recipes: [{ name: "base" }] },
    probe: { per_experiment: { gpus: 1 }, recipes: [{ name: "probe" }] },
  },
};

describe("the whole mission, as the draft changes it", () => {
  it("sets and leaves out a mission's and its base's keys", () => {
    expect(withMissionKey(DRAFT, "note", "why").note).toBe("why");
    expect(withMissionKey({ ...DRAFT, note: "why" }, "note", undefined)).not.toHaveProperty("note");
    const optioned = withBaseKey(DRAFT, "engine_options", ["--heartbeat-timeout=600"]);
    expect(engineOptionsOf(optioned)).toEqual(["--heartbeat-timeout=600"]);
    expect((optioned.base as Record<string, unknown>).config_file).toBe(BASE);
    expect(engineOptionsOf(DRAFT)).toEqual([]);
    expect(engineOptionsOf(withBaseKey({ name: "x" }, "config_file", BASE))).toEqual([]);
  });

  it("adds, renames in place and removes jobs, and sets their limits", () => {
    const added = withJobAdded(withJobAdded(DRAFT));
    expect(jobsOf(added).map(([name]) => name)).toEqual(["run", "probe", "job_0", "job_1"]);
    // The first free one: after a new file's `job_0`, `job_1`.
    expect(jobsOf(withJobAdded(withJobRemoved(added, "job_0"))).map(([name]) => name))
      .toEqual(["run", "probe", "job_1", "job_0"]);
    expect(jobsOf(added)[2]![1]).toEqual({ per_experiment: { gpus: 1 }, recipes: [{ name: "default" }] });
    expect(jobsOf(withJobRenamed(DRAFT, "run", "train")).map(([name]) => name)).toEqual(["train", "probe"]);
    expect(withJobRenamed(DRAFT, "run", "probe")).toBe(DRAFT);      // taken
    expect(withJobRenamed(DRAFT, "run", "")).toBe(DRAFT);
    expect(jobsOf(withJobRemoved(DRAFT, "run")).map(([name]) => name)).toEqual(["probe"]);
    const limited = withJobKey(DRAFT, "run", "max_parallel_experiments", 4);
    expect(jobsOf(limited)[0]![1].max_parallel_experiments).toBe(4);
    expect(jobsOf(withJobKey(limited, "run", "max_parallel_experiments", undefined))[0]![1]).not.toHaveProperty("max_parallel_experiments");
  });

  it("writes one session as config_file, more as config_files, none as neither", () => {
    const one = withRecipeSessions(DRAFT, "run", 0, ["configs/a.yaml"]);
    const recipe = (mission: Mission) => jobsOf(mission)[0]![1].recipes![0]!;
    expect(recipe(one)).toEqual({ name: "base", config_file: "configs/a.yaml" });
    const two = withRecipeSessions(one, "run", 0, ["configs/a.yaml", "configs/b.yaml"]);
    expect(recipe(two)).toEqual({ name: "base", config_files: ["configs/a.yaml", "configs/b.yaml"] });
    expect(recipeSessionsOf(recipe(two))).toEqual(["configs/a.yaml", "configs/b.yaml"]);
    expect(recipe(withRecipeSessions(two, "run", 0, []))).toEqual({ name: "base" });
    expect(recipeSessionsOf(recipe(one))).toEqual(["configs/a.yaml"]);
    expect(recipeSessionsOf({ name: "x" })).toEqual([]);
  });
});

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

const GRAPH = {
  files: [
    { path: BASE, kind: "session", problem: null, session_type: "training" },
    { path: "configs/large.yaml", kind: "session", problem: null, session_type: "training" },
    { path: "configs/common.yaml", kind: "fragment", problem: null, session_type: null },
  ],
  references: [],
  problems: [],
};

function repository(url: URL, sent: Sent): Response | undefined {
  if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
  if (url.pathname === "/api/v1/campaigns") return json([]);
  if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json({ path: BASE, places: [] });
  if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
  if (url.pathname === "/api/v1/config-graph") return json(GRAPH);
  if (url.pathname === "/api/v1/missions") return json({ items: [], next_cursor: null, warnings: [], unreachable_hosts: [] });
  if (url.pathname === "/api/v1/mission-files/preview") {
    const mission = (sent.body as { mission: Mission }).mission;
    const problems = mission.code === undefined ? [] : [{ message: "code.framework_from is required", kind: "invalid", location: { file: "missions/base.yaml", path: ["code"] } }];
    return json({ experiments: [], problems, warnings: [] });
  }
  return undefined;
}

const previews = (sent: (Sent & { url: URL })[]) =>
  sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview").map((item) => (item.body as { mission: Mission }).mission);

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("the mission, its jobs and their recipes' sessions are edited as forms", async () => {
  const { sent } = renderAt(`/mission-files/new?from=${BASE}`, repository);
  const mission = await screen.findByLabelText("The mission");
  fireEvent.change(within(mission).getByLabelText(/^Note/), { target: { value: "a smaller batch" } });

  const run = screen.getByLabelText("Job run");
  fireEvent.change(within(run).getByLabelText(/^At most at once/), { target: { value: "3" } });
  fireEvent.change(within(run).getByLabelText("Stop grace period: amount"), { target: { value: "300" } });
  fireEvent.change(within(run).getByLabelText(/^CPU cores/), { target: { value: "" } });
  const job = within(run).getByLabelText(/^Job name/);
  fireEvent.change(job, { target: { value: "train" } });
  fireEvent.blur(job);
  fireEvent.click(within(screen.getByLabelText("Job probe")).getByRole("button", { name: "Remove job probe" }));
  fireEvent.click(screen.getByRole("button", { name: "Add another job" }));

  await waitFor(() =>
    expect(previews(sent).at(-1)).toMatchObject({
      note: "a smaller batch",
      jobs: {
        train: { per_experiment: {}, max_parallel_experiments: 3, stop_grace_period: "300s" },
        job_0: { per_experiment: { gpus: 1 } },
      },
    }),
  );
  expect(Object.keys(previews(sent).at(-1)!.jobs as object)).toEqual(["train", "job_0"]);
});

test("optional recipe edits stay available after closing and reopening their section", async () => {
  renderAt(`/mission-files/new?from=${BASE}`, repository);
  const recipe = within(await screen.findByLabelText("Recipe 1 in run"));
  fireEvent.click(recipe.getByText("Overrides (0 configured)"));
  fireEvent.click(recipe.getByRole("button", { name: "Add an override to recipe 1 in run" }));
  const input = recipe.getByLabelText("Override 1 of recipe 1 in run: value") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "17" } });
  const summary = recipe.getByText("Overrides (1 configured)");
  fireEvent.click(summary);
  expect(summary.closest("details")?.open).toBe(false);
  fireEvent.click(summary);
  expect((recipe.getByLabelText("Override 1 of recipe 1 in run: value") as HTMLInputElement).value).toBe("17");
});

test("Advanced: each part asked in words and written into the mission, its problems shown", async () => {
  const { sent } = renderAt(`/mission-files/new?from=${BASE}`, repository);
  fireEvent.click(await screen.findByRole("button", { name: "Advanced" }));
  const last = () => previews(sent).at(-1) ?? {};
  const part = async (legend: string) => within(await screen.findByRole("group", { name: legend }));
  const pick = async (legend: string, label: RegExp, option: string) => {
    fireEvent.click((await part(legend)).getByLabelText(label));
    fireEvent.click(await screen.findByRole("option", { name: option, hidden: true }));
  };

  // The engine options, one field each, as the launch dialog asks them.
  fireEvent.change((await part("Engine options")).getByLabelText(/^Heartbeat timeout/), { target: { value: "600" } });
  await waitFor(() => expect((last().base as Record<string, unknown>)?.engine_options).toEqual(["--heartbeat-timeout=600"]));

  // The code to run: the working tree, then a commit cloned from a URL.
  await pick("Code to run", /^Code$/, "the working tree, as a snapshot");
  fireEvent.change((await part("Code to run")).getByLabelText(/^Untracked files up to/), { target: { value: "100M" } });
  await waitFor(() => expect(last().code_to_run).toEqual({ working_tree: { untracked_limit: "100M" } }));
  await pick("Code to run", /^Code$/, "the commit");
  await pick("Code to run", /^It reaches the host as/, "a clone the host makes from a URL");
  fireEvent.change((await part("Code to run")).getByLabelText(/^Clone URL/), { target: { value: "https://example.org/repo.git" } });
  await waitFor(() => expect(last().code_to_run).toEqual({ commit: { transfer: { git_clone: { url: "https://example.org/repo.git" } } } }));

  // How experiments find naavik and your code; a problem with it is shown under the section.
  await pick("naavik and your code", /^naavik comes from/, "installed in the host's Python environment");
  await waitFor(() => expect(last().code).toEqual({ framework_from: "installed" }));
  expect(await screen.findByText("code.framework_from is required")).toBeTruthy();

  // The Python packages, each key its own field; cleared, the section is left out.
  const requirements = (await part("Python packages")).getByLabelText(/^Requirements file/);
  fireEvent.change(requirements, { target: { value: "requirements/hpc.txt" } });
  await waitFor(() => expect(last().python_packages).toEqual({ requirements_file: "requirements/hpc.txt" }));
  fireEvent.change(requirements, { target: { value: "" } });
  await waitFor(() => expect(last()).not.toHaveProperty("python_packages"));

  // A torch build and its file: part of the mission once both are there.
  const packages = await part("Python packages");
  fireEvent.click(packages.getByRole("button", { name: "Add torch build" }));
  fireEvent.change(packages.getByLabelText("Torch build 1"), { target: { value: "cu126" } });
  fireEvent.change(packages.getByLabelText("Requirements file of torch build 1"), { target: { value: "requirements/cu126.txt" } });
  await waitFor(() => expect(last().python_packages).toEqual({ torch_builds: { cu126: "requirements/cu126.txt" } }));
  fireEvent.click(packages.getByRole("button", { name: "Remove torch build 1" }));
  await waitFor(() => expect(last()).not.toHaveProperty("python_packages"));
}, 15_000);

test("Advanced: a key its fields do not show (an earlier name) is shown as YAML, not hidden", async () => {
  const draft = { ...DRAFT, code: { framework: "dependency", paths: ["."] } };
  renderAt(`/mission-files/new?from=${BASE}`, (url, sent) =>
    url.pathname === `/api/v1/mission-draft/${BASE}` ? json(draft) : repository(url, sent));
  fireEvent.click(await screen.findByRole("button", { name: "Advanced" }));
  expect(await screen.findByText("code also sets framework, paths, which these fields do not show:")).toBeTruthy();
  expect(await screen.findByLabelText("code as YAML", {}, { timeout: 4000 })).toBeTruthy();
});

test("New mission starts the builder from a campaign's session picked by name", async () => {
  const campaign = { name: "vit", description: "", folder: "campaigns/vit", problem: null,
    sessions: ["configs/large.yaml"], missions: [], shared_components: [] };
  const { router } = renderAt("/campaigns/vit", (url, sent) =>
    url.pathname === "/api/v1/campaigns/vit" ? json(campaign) : repository(url, sent));
  fireEvent.click(await screen.findByRole("button", { name: "New mission" }));
  const dialog = await screen.findByRole("dialog", { name: "New mission" });
  const build = within(dialog).getByRole("button", { name: "Build it" });
  expect(build.hasAttribute("disabled")).toBe(true);
  fireEvent.click(await within(dialog).findByRole("button", { name: "configs/large.yaml" }));
  fireEvent.click(build);
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toEqual({ from: "configs/large.yaml", openedFrom: "campaign" });
});
