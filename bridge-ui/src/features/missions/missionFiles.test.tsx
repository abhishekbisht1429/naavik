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
    { at: ["session_config", "rng_seed"], address: { component: null, path: ["session_config", "rng_seed"] }, field_schema: null, asked: false, deprecated: null },
    { at: ["hooks", "checkpointer", "every"], address: { component: "checkpointer", path: ["every"] }, field_schema: null, asked: false, deprecated: null },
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

/** The app at `path`, opened from the pages `before` (the browser's history before it). */
function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined, before: string[] = []) {
  const bridge = fakeBridge((url, sent) => (url.pathname === "/api/v1/meta" ? json(META) : answer(url, sent)));
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [...before, path], initialIndex: before.length }) });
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
  return Object.assign(bridge, { router });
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

test("a place whose key is deprecated says so where it is picked, and what to do instead once it is", async () => {
  renderAt(`/missions/new?from=${BASE}&openedFrom=session`, (url, sent) => {
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json({ ...ADDRESSES, places: ADDRESSES.places.map((place) =>
      place.address.component ? { ...place, deprecated: "use call_every" } : place) });
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json(previewOf((sent.body as { mission: Mission }).mission));
    return undefined;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Add an override to recipe 1 in run" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Override 1 of recipe 1 in run: address" }));
  const deprecated = await screen.findByRole("option", { name: "checkpointer: every (deprecated)" });
  // Hidden: with no layout here, the list counts as scrolled away once it is placed.
  expect(screen.getByRole("option", { name: "session_config.rng_seed", hidden: true })).toBeTruthy();
  expect(screen.queryByText("deprecated: use call_every")).toBeNull();
  fireEvent.click(deprecated);
  expect(await screen.findByText("deprecated: use call_every")).toBeTruthy();
});

test("a new mission file from a session file: a vary row picked from its places, previewed, created, then its mission page", async () => {
  const bridge = renderAt(`/missions/new?from=${BASE}&openedFrom=session`, (url, sent) => {
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [{ name: "cluster", transport: "local", scheduler: "host", problem: null }] });
    // Its being uncommitted keeps only a launch from it.
    if (url.pathname === "/api/v1/mission-files/preview") return json(previewOf((sent.body as { mission: Mission }).mission));
    if (url.pathname === "/api/v1/mission-files" && sent.method === "POST") return json({ path: "missions/base.yaml", sha256: "s1" }, 201);
    return undefined;
  }, [`/sessions/${BASE}`]);
  expect(await screen.findByRole("heading", { name: "New mission" })).toBeTruthy();
  expect(screen.getByLabelText("Mission file")).toHaveProperty("value", "missions/base.yaml");
  // Not created yet, it has no mission page: back goes where it was opened from.
  expect(screen.getByRole("link", { name: "Back to Session base" }).getAttribute("href")).toBe(`/sessions/${BASE}`);
  fireEvent.click(screen.getByRole("button", { name: "Add a vary row to recipe 1 in run" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Vary 1 of recipe 1 in run: address" }));
  fireEvent.click(await screen.findByRole("option", { name: "session_config.rng_seed" }));
  fireEvent.change(screen.getByLabelText("Vary 1 of recipe 1 in run: values"), { target: { value: "1, 2, 3" } });
  const table = await screen.findByRole("table", { name: "Experiments" });
  await waitFor(() => expect(within(table).getAllByRole("row").length).toBe(4), { timeout: 3000 });
  expect(within(table).getByText("run/base/002")).toBeTruthy();
  expect(screen.queryByText("missions/base.yaml is not committed")).toBeNull();
  const previews = () => bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview")
    .map((item) => item.body as { host?: string | null; code_from?: string });
  expect(previews().every((body) => body.code_from === "working_tree")).toBe(true);
  fireEvent.click(screen.getByRole("combobox", { name: "Preview host" }));
  fireEvent.click(await screen.findByRole("option", { name: "cluster", hidden: true }));
  await waitFor(() => expect(previews().at(-1)?.host).toBe("cluster"), { timeout: 3000 });
  // Launching, and the code it runs, are the mission page's.
  expect(screen.queryByRole("button", { name: "Launch" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Code override for this launch" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Create mission" }));
  // Created: its mission page, in the form's place: back from it is where the form was opened from.
  await waitFor(() => expect(bridge.router.state.location.pathname).toBe("/missions/missions/base.yaml"));
  const saved = bridge.sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/mission-files");
  const body = saved?.body as { path: string; mission: Mission; expected_sha256: string | null };
  expect(body.path).toBe("missions/base.yaml");
  expect(body.expected_sha256).toBeNull();
  expect(firstRecipe(body.mission).vary).toEqual([{ path: ["session_config", "rng_seed"], values: [1, 2, 3] }]);
  bridge.router.history.back();
  await waitFor(() => expect(bridge.router.state.location.pathname).toBe(`/sessions/${BASE}`));
});

test("a new mission's file follows its name until a path is typed", async () => {
  renderAt(`/missions/new?from=${BASE}&openedFrom=campaign`, (url, sent) => {
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([{ name: "vit", description: "", folder: "configs", problem: null, sessions: [BASE], missions: [] }]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json(previewOf((sent.body as { mission: Mission }).mission));
    if (url.pathname === "/api/v1/mission-files" && sent.method === "POST")
      return json({ path: (sent.body as { path: string }).path, sha256: "s1" }, 201);
    return undefined;
  });
  expect(await screen.findByRole("heading", { name: "New mission" })).toBeTruthy();
  const file = () => screen.getByLabelText("Mission file") as HTMLInputElement;
  // Named after its session at first, in its campaign's missions folder.
  expect(file().value).toBe("configs/missions/base.yaml");
  fireEvent.change(screen.getByRole("textbox", { name: /^Name/ }), { target: { value: "lr-sweep" } });
  expect(file().value).toBe("configs/missions/lr-sweep.yaml");
  // A path typed is kept, whatever the name becomes.
  fireEvent.change(file(), { target: { value: "configs/missions/sweeps/first.yaml" } });
  fireEvent.change(screen.getByRole("textbox", { name: /^Name/ }), { target: { value: "lr-sweep-2" } });
  expect(file().value).toBe("configs/missions/sweeps/first.yaml");
});

test("a new mission renamed is created as a file of its new name", async () => {
  const bridge = renderAt(`/missions/new?from=${BASE}&openedFrom=campaign`, (url, sent) => {
    if (url.pathname === `/api/v1/mission-draft/${BASE}`) return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([{ name: "vit", description: "", folder: "configs", problem: null, sessions: [BASE], missions: [] }]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json(previewOf((sent.body as { mission: Mission }).mission));
    if (url.pathname === "/api/v1/mission-files" && sent.method === "POST")
      return json({ path: (sent.body as { path: string }).path, sha256: "s1" }, 201);
    return undefined;
  });
  expect(await screen.findByRole("heading", { name: "New mission" })).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: /^Name/ }), { target: { value: "lr-sweep" } });
  fireEvent.click(screen.getByRole("button", { name: "Create mission" }));
  await waitFor(() => expect(bridge.router.state.location.pathname).toBe("/missions/configs/missions/lr-sweep.yaml"));
  const saved = bridge.sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/mission-files");
  const body = saved?.body as { path: string; mission: Mission };
  expect(body.path).toBe("configs/missions/lr-sweep.yaml");
  expect(body.mission.name).toBe("lr-sweep");
});

test("a new mission goes back to where it was opened from: a launch's analysis, a campaign, a generated mission", async () => {
  const answer = (url: URL) => {
    if (url.pathname === `/api/v1/mission-draft/${BASE}` || url.pathname === "/api/v1/mission-draft/analysis") return json(DRAFT);
    if (url.pathname === "/api/v1/campaigns") return json([{ name: "vit", description: "", folder: "configs", problem: null, sessions: [BASE], missions: [] }]);
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json(previewOf(DRAFT));
    return undefined;
  };
  const backTo = async (path: string) => {
    renderAt(path, answer);
    const back = await screen.findByRole("link", { name: /^Back to / });
    const said = [back.textContent, back.getAttribute("href")];
    cleanup();
    return said;
  };
  const picks = encodeURIComponent(JSON.stringify({ "cpu/seeds/000": [2] }));
  expect(await backTo(`/missions/new?from=${BASE}&analyse=train-1&picks=${picks}`)).toEqual(["Back to Launch train-1", "/launches/train-1"]);
  expect(await backTo(`/missions/new?from=${BASE}&openedFrom=campaign`)).toEqual(["Back to campaign vit", "/campaigns/vit"]);
  expect(await backTo(`/missions/new?from=${BASE}&openedFrom=mission`)).toEqual(["Back to Mission base", `/missions/${BASE}`]);
  expect(await backTo(`/missions/new?from=${BASE}`)).toEqual(["Back to Session base", `/sessions/${BASE}`]);
});

test("an opened mission file goes back to its mission page", async () => {
  renderAt("/missions/missions/sweep.yaml?edit=true", (url) => {
    if (url.pathname === "/api/v1/mission-files/missions/sweep.yaml") {
      return json({ path: "missions/sweep.yaml", sha256: "s0", text: "# the sweep\n", mission: DRAFT });
    }
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json(previewOf(DRAFT));
    return undefined;
  });
  const back = await screen.findByRole("link", { name: "Back to its mission page" });
  expect(back.getAttribute("href")).toBe("/missions/missions/sweep.yaml");
});

test("a job's recipes come first, then the resources every experiment of it gets; the preview below", async () => {
  renderAt("/missions/missions/sweep.yaml?edit=true", (url) => {
    if (url.pathname === "/api/v1/mission-files/missions/sweep.yaml") {
      return json({ path: "missions/sweep.yaml", sha256: "s0", text: "# the sweep\n", mission: DRAFT });
    }
    if (url.pathname === `/api/v1/session-addresses/${BASE}`) return json(ADDRESSES);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/mission-files/preview") return json(previewOf(DRAFT));
    return undefined;
  });
  const job = within(await screen.findByLabelText("Job run"));
  const resources = job.getByText("Job resources");
  expect(job.getByLabelText("Recipe 1 in run").compareDocumentPosition(resources) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(job.getByText("Every experiment in this job gets these resources, each its own.")).toBeTruthy();
  const preview = screen.getByRole("heading", { name: "Preview", level: 4 });
  const experiments = await screen.findByRole("heading", { name: /^Experiments preview/, level: 5 });
  expect(preview.compareDocumentPosition(experiments) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await waitFor(() => expect(experiments.textContent).toContain("1 experiment"));
  expect(experiments.textContent).not.toContain("1 experiments");
});

test("a vary row the session refuses shows its problem on that row", async () => {
  const mission: Mission = {
    ...DRAFT,
    jobs: { run: { recipes: [{ name: "base", vary: [{ component: "nope", path: "every", values: [1] }] }] } },
  };
  renderAt("/missions/missions/sweep.yaml?edit=true", (url) => {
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
