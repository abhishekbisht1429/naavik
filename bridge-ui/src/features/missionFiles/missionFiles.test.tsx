import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import {
  addressLabel,
  addressOfRow,
  freeName,
  type Mission,
  problemsAt,
  valueOf,
  valuesOf,
  valueText,
  withRecipeAdded,
  withRowAdded,
  withRowAddress,
  withRowRemoved,
  withRowValue,
} from "./draft";

afterEach(cleanup);

/** The first recipe of the job `run`, as the draft holds it. */
function firstRecipe(mission: Mission): Record<string, unknown> {
  const recipe = (mission.jobs as Record<string, { recipes: Record<string, unknown>[] }>).run?.recipes[0];
  if (!recipe) throw new Error("no recipe");
  return recipe;
}

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const BASE = "configs/base.yaml";
const DRAFT: Mission = {
  format_version: 1,
  name: "base",
  project_file: "naavik-project.yaml",
  base: { config_file: BASE },
  jobs: { run: { per_experiment: { cpus: 2, walltime: "00:10:00" }, recipes: [{ name: "base", overrides: [] }] } },
};
const ADDRESSES: Model<"SessionAddresses"> = {
  path: BASE,
  places: [
    { at: ["session_config", "rng_seed"], address: { component: null, path: ["session_config", "rng_seed"] } },
    { at: ["hooks", "checkpointer", "every"], address: { component: "checkpointer", path: ["every"] } },
  ],
};

test("a draft is changed row by row, never reinterpreted", () => {
  let mission = withRowAdded(DRAFT, "run", 0, "vary");
  mission = withRowAddress(mission, "run", 0, "vary", 0, { component: "checkpointer", path: ["every"] });
  mission = withRowValue(mission, "run", 0, "vary", 0, valuesOf("1, 2, relu"));
  const recipe = firstRecipe(mission);
  expect(recipe.vary).toEqual([{ component: "checkpointer", path: ["every"], values: [1, 2, "relu"] }]);
  expect(recipe.overrides).toEqual([]);
  expect(DRAFT.jobs).toEqual({ run: { per_experiment: { cpus: 2, walltime: "00:10:00" }, recipes: [{ name: "base", overrides: [] }] } });
  const removed = withRowRemoved(mission, "run", 0, "vary", 0);
  expect(firstRecipe(removed)).not.toHaveProperty("vary");
  const added = withRecipeAdded(withRecipeAdded(DRAFT, "run"), "run");
  expect((added.jobs as Record<string, { recipes: { name: string }[] }>).run?.recipes.map((item) => item.name)).toEqual([
    "base",
    "recipe",
    "recipe-2",
  ]);
  expect(freeName(["a", "a-2"], "a")).toBe("a-3");
});

test("values are typed as JSON, a plain word as a string; addresses read as people write them", () => {
  expect(valueOf("2")).toBe(2);
  expect(valueOf("0.1")).toBe(0.1);
  expect(valueOf("relu")).toBe("relu");
  expect(valueOf('"2"')).toBe("2");
  expect(valueOf("")).toBeNull();
  expect(valuesOf("[1, 2]")).toEqual([1, 2]);
  expect(valuesOf("")).toEqual([]);
  expect(valueText("relu")).toBe("relu");
  expect(valueText("2")).toBe('"2"');
  expect(addressOfRow({ path: "optimizer.kwargs.lr" })).toEqual({ component: null, path: ["optimizer", "kwargs", "lr"] });
  expect(addressOfRow({ path: "" })).toBeNull();
  expect(addressLabel({ component: "opt", path: ["groups", { name: "head" }, "lr"] })).toBe("opt: groups[name=head].lr");
  const problems = [
    { message: "a", kind: "invalid_value", location: { file: null, path: ["jobs", "run", "recipes", 0, "vary", 1] } },
    { message: "b", kind: "launch_only", location: null },
  ];
  expect(problemsAt(problems, ["jobs", "run", "recipes", 0, "vary", 1]).map((item) => item.message)).toEqual(["a"]);
  expect(problemsAt(problems, ["jobs", "run", "recipes", 0], true).map((item) => item.message)).toEqual(["a"]);
  expect(problemsAt(problems, ["jobs", "run", "recipes", 0]).length).toBe(0);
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
  return bridge;
}

function previewOf(mission: Mission): Model<"Preview"> {
  const recipe = firstRecipe(mission);
  const values = ((recipe.vary as { values: unknown[] }[] | undefined)?.[0]?.values ?? [null]) as unknown[];
  return {
    warnings: [],
    experiments: values.map((value, index) => ({
      name: `run/base/${String(index).padStart(3, "0")}`,
      group: "run",
      experiment: "base",
      config_file: null,
      source: null,
      variant: value === null ? [] : [{ address: { path: ["session_config", "rng_seed"] }, value }],
    })),
    problems: [{ message: "missions/base.yaml is not committed", kind: "launch_only", location: null }],
    code_from: "commit",
    snapshot: null,
    data_migration: null,
  };
}

test("a new mission file from a session file: a vary row picked from its places, previewed, saved", async () => {
  const bridge = renderAt(`/mission-files/new?from=${BASE}`, (url, sent) => {
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [{ name: "cluster", transport: "local", scheduler: "host", problem: null }] });
    if (url.pathname === "/api/v1/mission-files/preview") {
      const body = sent.body as { mission: Mission; code_from?: string };
      const found = previewOf(body.mission);
      if (body.code_from === "working_tree") return json({ ...found, problems: [], code_from: "working_tree", snapshot: "1 modified" });
      // The commit has not even the project file: not only its being uncommitted keeps it from launching.
      return json({ ...found, problems: [...found.problems, { message: "project file 'p.yaml' does not exist", kind: "invalid_value", location: null }] });
    }
    if (url.pathname === "/api/v1/mission-files" && sent.method === "POST") return json({ path: "missions/base.yaml", sha256: "s1" }, 201);
    return undefined;
  });
  expect(await screen.findByRole("heading", { name: "New mission config" })).toBeTruthy();
  expect(screen.getByLabelText("Mission file")).toHaveProperty("value", "missions/base.yaml");
  fireEvent.click(screen.getByRole("button", { name: "Add a vary row to recipe 1 in run" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Vary 1 of recipe 1 in run: address" }));
  fireEvent.click(await screen.findByRole("option", { name: "session_config.rng_seed" }));
  fireEvent.change(screen.getByLabelText("Vary 1 of recipe 1 in run: values"), { target: { value: "1, 2, 3" } });
  const table = await screen.findByRole("table", { name: "Experiments" });
  await waitFor(() => expect(within(table).getAllByRole("row").length).toBe(4), { timeout: 3000 });
  expect(within(table).getByText("run/base/002")).toBeTruthy();
  expect(screen.getByText("missions/base.yaml is not committed")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Save mission" }));
  expect(await screen.findByText("Commit it to launch it, or run the working tree")).toBeTruthy();
  const saved = bridge.sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/mission-files");
  const body = saved?.body as { path: string; mission: Mission; expected_sha256: string | null };
  expect(body.path).toBe("missions/base.yaml");
  expect(body.expected_sha256).toBeNull();
  expect(firstRecipe(body.mission).vary).toEqual([{ path: ["session_config", "rng_seed"], values: [1, 2, 3] }]);
  expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty("disabled", true);

  // The host and working tree are used by preview and launch.
  fireEvent.click(screen.getByRole("combobox", { name: "Launch host" }));
  fireEvent.click(await screen.findByRole("option", { name: "cluster", hidden: true }));
  fireEvent.click(screen.getByRole("combobox", { name: "Code override for this launch" }));
  fireEvent.click(await screen.findByRole("option", { name: "the working tree, as a snapshot", hidden: true }));
  expect((await screen.findByLabelText("How it runs the code", {}, { timeout: 3000 })).textContent).toContain("picked here");
  expect(screen.queryByText("project file 'p.yaml' does not exist")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Launch" }));
  await waitFor(() => expect(bridge.sent.find((item) => item.url.pathname === "/api/v1/operations/launch/prepare")?.body)
    .toEqual({ mission_file: "missions/base.yaml", host: "cluster", code_from: "working_tree" }));
});

test("on a host that runs the working tree, Launch says what its snapshot takes", async () => {
  const note = "snapshot of the working tree on abc: 1 modified, 0 untracked file(s) (0 B)";
  renderAt(`/mission-files/new?from=${BASE}`, (url, sent) => {
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview")
      return json({ ...previewOf((sent.body as { mission: Mission }).mission), problems: [], code_from: "working_tree", snapshot: note });
    if (url.pathname === "/api/v1/mission-files" && sent.method === "POST") return json({ path: "missions/base.yaml", sha256: "s1" }, 201);
    return undefined;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Save mission" }));
  expect((await screen.findByLabelText("How it runs the code")).textContent).toContain(note);
  await waitFor(() => expect(screen.getByRole("button", { name: "Launch" })).toHaveProperty("disabled", false));
  expect(screen.getByRole("combobox", { name: "Code override for this launch" }).getAttribute("placeholder")).toBe("the working tree, as a snapshot (code_to_run)");
});

test("a vary row the session refuses shows its problem on that row", async () => {
  const mission: Mission = {
    ...DRAFT,
    jobs: { run: { recipes: [{ name: "base", vary: [{ component: "nope", path: "every", values: [1] }] }] } },
  };
  renderAt("/mission-files/missions/sweep.yaml", (url) => {
    if (url.pathname === "/api/v1/mission-files/missions/sweep.yaml") {
      return json({ path: "missions/sweep.yaml", sha256: "s0", text: "# the sweep\n", mission });
    }
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") {
      return json({
        warnings: [],
        experiments: [],
        problems: [
          { message: "component 'nope' is not listed", kind: "invalid_value", location: { file: null, path: ["jobs", "run", "recipes", 0, "vary", 0] } },
        ],
      });
    }
    return undefined;
  });
  const recipe = await screen.findByLabelText("Recipe 1 in run");
  expect(await within(recipe).findByText("component 'nope' is not listed")).toBeTruthy();
  expect(within(recipe).getByRole("combobox", { name: "Vary 1 of recipe 1 in run: address" })).toHaveProperty("value", "nope: every");
  expect(screen.getByRole("button", { name: "Save mission" })).toHaveProperty("disabled", true);
});
