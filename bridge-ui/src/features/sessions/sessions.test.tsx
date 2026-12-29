import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { type ConfigFile, countsByType, folderOf, nameOf, sessionFolders, typeLabel } from "./sessions";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

function file(path: string, extra: Partial<ConfigFile> = {}): ConfigFile {
  return { path, kind: "session", problem: null, session_type: "training", modified: null, runs_session_types: null, declared_name: null, ...extra };
}

const FILES: ConfigFile[] = [
  file("configs/vit/small.yaml"),
  file("configs/vit/base.yml"),
  file("configs/probe.yaml", { session_type: "analysis" }),
  file("configs/broken.yaml", { session_type: null, problem: "includes missing.yaml, which does not exist" }),
  file("configs/common/model.yaml", { kind: "fragment", session_type: null }),
  file("top.yaml"),
];

describe("the sessions as the window lists them", () => {
  it("are by type, then by folder, each folder's by name", () => {
    expect(sessionFolders(FILES, "training", "")).toEqual([
      { folder: "", sessions: [FILES[5]] },
      { folder: "configs", sessions: [FILES[3]] },
      { folder: "configs/vit", sessions: [FILES[1], FILES[0]] },
    ]);
    expect(sessionFolders(FILES, "analysis", "").map((folder) => folder.sessions.map((item) => item.path))).toEqual([
      ["configs/broken.yaml", "configs/probe.yaml"],
    ]);
  });

  it("are filtered by any part of their path, in any case", () => {
    expect(sessionFolders(FILES, "training", " VIT/S ").flatMap((folder) => folder.sessions.map((item) => item.path))).toEqual([
      "configs/vit/small.yaml",
    ]);
  });

  it("are counted by type, and named without their folder and suffix", () => {
    expect([...countsByType(FILES)]).toEqual([
      ["training", 3],
      ["analysis", 1],
    ]);
    expect([nameOf("configs/vit/base.yml"), nameOf("top.yaml"), folderOf("top.yaml"), typeLabel("analysis")]).toEqual([
      "base",
      "top",
      "",
      "Analysis",
    ]);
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
  return { router, sent: bridge.sent, asked: bridge.asked };
}

/** A campaign whose folder is `configs`: the sessions of FILES are its. */
const CAMPAIGN = { name: "vit", description: "how ViTs scale", folder: "configs", problem: null, missions: [], shared_components: [] };

function repository(files: ConfigFile[]) {
  const known = [...files];
  return (url: URL, sent: Sent): Response | undefined => {
    if (url.pathname === "/api/v1/missions") return json({ items: [], next_cursor: null, warnings: [], unreachable_hosts: [] });
    if (url.pathname === "/api/v1/config-graph") return json({ files: known, references: [], problems: [] });
    if (url.pathname === "/api/v1/campaigns/vit")
      return json({ ...CAMPAIGN, sessions: known.filter((item) => item.kind === "session").map((item) => item.path) });
    if (url.pathname === "/api/v1/session-types") return json(["analysis", "training"]);
    if (url.pathname === "/api/v1/session-config")
      return json({ required: ["components_package", "rng_seed", "sessions_dir"], optional: { device: "cpu" },
        run_length: url.searchParams.get("session_type") === "analysis" ? [] : ["max_iterations", "epochs"] });
    if (url.pathname === "/api/v1/configs/configs/sessions/vit/tiny.yaml")
      return json({ path: "configs/sessions/vit/tiny.yaml", sha256: "a", text: "", sources: [], session: { kind: "mapping", entries: [] }, components: [], problems: [] });
    if (url.pathname === "/api/v1/sessions/new/check" && sent.method === "POST") {
      const body = sent.body as { name: string; session_config: { components_package: string } };
      const fieldProblems: Record<string, string[]> = {};
      if (body.name === "taken") fieldProblems.name = ["configs/sessions/taken.yaml already exists; a new session never replaces a file"];
      if (body.session_config.components_package === "missing.pkg")
        fieldProblems["session_config.components_package"] = ["cannot import the components package missing.pkg: No module named 'missing'"];
      const saveable = Object.keys(fieldProblems).length === 0;
      // As the framework names a folder under code.python_paths (src): its dotted name.
      const typed = body.session_config.components_package;
      const named = typed.startsWith("src/") ? typed.slice(4).replace(/\/$/, "").replaceAll("/", ".") : typed;
      return json({ path: saveable ? `configs/sessions/${body.name}.yaml` : null, field_problems: fieldProblems, problems: [], saveable,
        components_package: named });
    }
    if (url.pathname === "/api/v1/sessions/new" && sent.method === "POST") {
      const body = sent.body as { name: string; session_type: string };
      if (body.name === "taken")
        return json({ code: "invalid", message: "configs/sessions/taken.yaml already exists", problems: [{ message: "configs/sessions/taken.yaml already exists", kind: "other", location: null }] }, 422);
      known.push(file(`configs/sessions/${body.name}.yaml`, { session_type: body.session_type }));
      return json({ path: `configs/sessions/${body.name}.yaml`, sha256: "a" }, 201);
    }
    return undefined;
  };
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

/** The campaign's page, its Sessions tab open. */
async function openSessions() {
  fireEvent.click(await screen.findByRole("tab", { name: /^Sessions/ }));
  return screen.findByRole("tabpanel", { name: /^Sessions/ });
}

test("a campaign's Sessions lists each type's sessions, filtered, and opens one", async () => {
  const { router } = renderAt("/campaigns/vit", repository(FILES));
  const window = await openSessions();
  const list = await within(window).findByLabelText("Sessions");
  expect(within(list).getByRole("link", { name: "small" })).toBeTruthy();
  expect(within(window).getByRole("tab", { name: /^Training\s*3$/ })).toBeTruthy();
  expect(within(list).getByText("problem")).toBeTruthy();       // the unreadable one, under every type
  fireEvent.click(within(window).getByRole("tab", { name: /^Analysis\s*1$/ }));
  expect(within(list).getByRole("link", { name: "probe" })).toBeTruthy();
  expect(within(list).queryByRole("link", { name: "small" })).toBeNull();
  fireEvent.change(within(window).getByLabelText("Filter sessions"), { target: { value: "nothing" } });
  expect(within(list).getByText("No session matches")).toBeTruthy();
  fireEvent.change(within(window).getByLabelText("Filter sessions"), { target: { value: "" } });
  expect(within(list).queryByRole("link", { name: /^New mission/ })).toBeNull();
  fireEvent.click(within(list).getByRole("link", { name: "probe" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/sessions/configs/probe.yaml"));
});

test("New session writes one in the campaign, and opens it", async () => {
  const { router, sent } = renderAt("/campaigns/vit", repository(FILES));
  const window = await openSessions();
  fireEvent.click(within(window).getByRole("button", { name: "New session" }));
  const dialog = await screen.findByRole("dialog", { name: "New session" });
  const create = within(dialog).getByRole("button", { name: "Create" });
  expect(create.hasAttribute("disabled")).toBe(true);
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "taken" } });
  fireEvent.change(within(dialog).getByLabelText("Components package"), { target: { value: "project.components" } });
  expect(await within(dialog).findByText("written as configs/sessions/taken.yaml")).toBeTruthy();
  // How long it runs is required: in iterations (or epochs), as the bridge describes it.
  expect(create.hasAttribute("disabled")).toBe(true);
  fireEvent.change(await within(dialog).findByLabelText("Iterations"), { target: { value: "50" } });
  // Checked before anything is written: the name is taken, said on the name, and Create waits.
  expect(await within(dialog).findByText(/taken.yaml already exists/)).toBeTruthy();
  expect(create.hasAttribute("disabled")).toBe(true);
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "vit/tiny" } });
  await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
  expect(within(dialog).queryByText(/already exists/)).toBeNull();
  fireEvent.click(create);
  await waitFor(() => expect(router.state.location.pathname).toBe("/sessions/configs/sessions/vit/tiny.yaml"));
  const posted = sent.filter((item) => item.url.pathname === "/api/v1/sessions/new").at(-1)!;
  expect(posted.body).toEqual({
    name: "vit/tiny",
    session_type: "training",
    campaign: "vit",
    session_config: { rng_seed: 0, sessions_dir: "runs", components_package: "project.components", max_iterations: 50 },
  });
});

test("New session with a components package the project cannot import says so on that field, writing nothing", async () => {
  const { sent } = renderAt("/campaigns/vit", repository(FILES));
  const window = await openSessions();
  fireEvent.click(within(window).getByRole("button", { name: "New session" }));
  const dialog = await screen.findByRole("dialog", { name: "New session" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "vit/tiny" } });
  fireEvent.change(within(dialog).getByLabelText("Components package"), { target: { value: "missing.pkg" } });
  fireEvent.change(await within(dialog).findByLabelText("Iterations"), { target: { value: "50" } });
  const field = within(dialog).getByLabelText("Components package");
  expect(await within(dialog).findByText(/cannot import the components package missing.pkg/)).toBeTruthy();
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(within(dialog).getByRole("button", { name: "Create" }).hasAttribute("disabled")).toBe(true);
  expect(sent.some((item) => item.url.pathname === "/api/v1/sessions/new")).toBe(false);
});

test("New session takes the components package as its folder, saying the dotted name it is saved as", async () => {
  renderAt("/campaigns/vit", repository(FILES));
  const window = await openSessions();
  fireEvent.click(within(window).getByRole("button", { name: "New session" }));
  const dialog = await screen.findByRole("dialog", { name: "New session" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "vit/tiny" } });
  fireEvent.change(within(dialog).getByLabelText("Components package"), { target: { value: "project.components" } });
  fireEvent.change(await within(dialog).findByLabelText("Iterations"), { target: { value: "50" } });
  const create = within(dialog).getByRole("button", { name: "Create" });
  await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
  // A dotted name is saved as typed: nothing more said.
  expect(within(dialog).queryByText(/saved as/)).toBeNull();
  fireEvent.change(within(dialog).getByLabelText("Components package"), { target: { value: "src/project/components/" } });
  expect(await within(dialog).findByText("saved as project.components")).toBeTruthy();
});

test("New session runs for a number of epochs instead, when asked", async () => {
  const { router, sent } = renderAt("/campaigns/vit", repository(FILES));
  const window = await openSessions();
  fireEvent.click(within(window).getByRole("button", { name: "New session" }));
  const dialog = await screen.findByRole("dialog", { name: "New session" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "vit/tiny" } });
  fireEvent.change(within(dialog).getByLabelText("Components package"), { target: { value: "project.components" } });
  fireEvent.click(await within(dialog).findByRole("radio", { name: "by epochs" }));
  fireEvent.change(within(dialog).getByLabelText("Epochs"), { target: { value: "3" } });
  const create = within(dialog).getByRole("button", { name: "Create" });
  await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(router.state.location.pathname).toBe("/sessions/configs/sessions/vit/tiny.yaml"));
  const posted = sent.filter((item) => item.url.pathname === "/api/v1/sessions/new").at(-1)!;
  expect(posted.body).toEqual({
    name: "vit/tiny",
    session_type: "training",
    campaign: "vit",
    session_config: { rng_seed: 0, sessions_dir: "runs", components_package: "project.components", epochs: 3 },
  });
});

test("New session asks no length of an analysis session, which runs one pass", async () => {
  const { router, sent } = renderAt("/campaigns/vit", repository(FILES));
  const window = await openSessions();
  fireEvent.click(within(window).getByRole("button", { name: "New session" }));
  const dialog = await screen.findByRole("dialog", { name: "New session" });
  expect(await within(dialog).findByText("Length")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "vit/probe" } });
  fireEvent.change(within(dialog).getByLabelText("Components package"), { target: { value: "project.components" } });
  fireEvent.click(within(dialog).getByLabelText("Session type"));
  fireEvent.click(await screen.findByRole("option", { name: "Analysis", hidden: true }));
  await waitFor(() => expect(within(dialog).queryByText("Length")).toBeNull());
  const create = within(dialog).getByRole("button", { name: "Create" });
  await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(router.state.location.pathname).toBe("/sessions/configs/sessions/vit/probe.yaml"));
  const posted = sent.filter((item) => item.url.pathname === "/api/v1/sessions/new").at(-1)!;
  expect(posted.body).toEqual({
    name: "vit/probe",
    session_type: "analysis",
    campaign: "vit",
    session_config: { rng_seed: 0, sessions_dir: "runs", components_package: "project.components" },
  });
});

test("a repository that cannot be read says so", async () => {
  renderAt("/campaigns/vit", (url) =>
    url.pathname === "/api/v1/config-graph"
      ? json({ code: "failed", message: "not a git repository", problems: [] }, 400)
      : repository(FILES)(url, { method: "GET", body: undefined }),
  );
  const window = await openSessions();
  expect(await within(window).findByText("not a git repository")).toBeTruthy();
});

test("a campaign's sessions are a week's at first; Load older shows the rest, and a name typed finds them all", async () => {
  const old = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  const recent = new Date().toISOString();
  renderAt("/campaigns/vit", repository([file("configs/new.yaml", { modified: recent }), file("configs/old.yaml", { modified: old })]));
  const window = await openSessions();
  const list = await within(window).findByLabelText("Sessions");
  expect(await within(list).findByRole("link", { name: "new" })).toBeTruthy();
  expect(within(list).queryByRole("link", { name: "old" })).toBeNull();
  fireEvent.change(within(window).getByLabelText("Filter sessions"), { target: { value: "old" } });
  expect(within(list).getByRole("link", { name: "old" })).toBeTruthy();
  fireEvent.change(within(window).getByLabelText("Filter sessions"), { target: { value: "" } });
  fireEvent.click(within(list).getByRole("button", { name: "Load older (1)" }));
  expect(within(list).getByRole("link", { name: "old" })).toBeTruthy();
  expect(within(list).queryByRole("button", { name: /Load older/ })).toBeNull();
});

test("a session's card shows the shared files it includes and the missions running it, not its components", async () => {
  const small = "configs/vit/small.yaml";
  const answer = repository(FILES);
  const { router, asked } = renderAt("/campaigns/vit", (url, sent) => {
    if (url.pathname === "/api/v1/config-graph") return json({ files: FILES, problems: [], references: [
      { source: small, target: "configs/shared-components/optim.yaml", relation: "includes", at: ["includes", 0] },
      { source: small, target: "shared-components/data.yaml", relation: "includes", at: ["includes", 1] },
      { source: "configs/missions/sweep.yaml", target: small, relation: "runs", at: null },
    ] });
    if (url.pathname === `/api/v1/configs/${small}`)
      return json({ path: small, sha256: "s", text: "", sources: [], problems: [], session: { kind: "mapping", entries: [] },
        components: [{ instance: "optimizer", component: "adam", path: ["optimizer"] }] });
    return answer(url, sent);
  });
  const window = await openSessions();
  const card = await within(window).findByLabelText(`Session ${small}`);
  const uses = within(card).getByLabelText("Shared files it includes");
  expect(within(card).queryByLabelText("Its components")).toBeNull();
  expect(asked.some((url) => url.pathname === `/api/v1/configs/${small}`)).toBe(false);
  const level = (name: string) => within(within(uses).getByRole("link", { name: new RegExp(`^${name}`) })).getByText(/^(this campaign|global)$/).textContent;
  expect(level("optim")).toBe("this campaign");
  expect(level("data")).toBe("global");
  fireEvent.click(within(card).getByRole("button", { name: "Show usage in missions (1)" }));
  fireEvent.click(within(within(card).getByLabelText("Missions running it")).getByRole("link", { name: "configs/missions/sweep.yaml" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/configs/missions/sweep.yaml"));
});

test("the side tabs collapse to a strip, still choosing, and open again, remembered", async () => {
  renderAt("/campaigns/vit", repository(FILES));
  const window = await openSessions();
  expect(await within(window).findByRole("tab", { name: /^Analysis\s*1$/ })).toBeTruthy();
  fireEvent.click(within(window).getByRole("button", { name: "Collapse the side tabs" }));
  fireEvent.click(within(window).getByRole("tab", { name: /^Analysis\s*1$/ }));
  const list = within(window).getByLabelText("Sessions");
  expect(within(list).getByRole("link", { name: "probe" })).toBeTruthy();
  expect(localStorage.getItem("naavik.side-tabs.collapsed")).toBe("true");
  fireEvent.click(within(window).getByRole("button", { name: "Expand the side tabs" }));
  expect(within(window).getByRole("button", { name: "Collapse the side tabs" })).toBeTruthy();
});

test("a campaign's sessions are newest edit first; Name and Folder order them otherwise, the choice kept; pinned stay first", async () => {
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const files = [file("configs/vit/a.yaml", { modified: hoursAgo(30) }), file("configs/b.yaml", { modified: hoursAgo(3) }),
    file("configs/vit/c.yaml")];
  renderAt("/campaigns/vit", repository(files));
  let window = await openSessions();
  let list = await within(window).findByLabelText("Sessions");
  const names = () => within(list).getAllByRole("link").map((link) => link.textContent);
  // Newest first; a session whose edit time is not known last; each says its folder.
  await waitFor(() => expect(names()).toEqual(["b", "a", "c"]));
  expect(within(within(list).getByLabelText("Session configs/vit/a.yaml")).getByText("vit/")).toBeTruthy();

  fireEvent.click(within(window).getByRole("radio", { name: "Name" }));
  expect(names()).toEqual(["a", "b", "c"]);
  fireEvent.click(within(window).getByRole("radio", { name: "Folder" }));
  expect(within(list).getByLabelText("Folder configs/vit")).toBeTruthy();
  expect(names()).toEqual(["b", "a", "c"]);   // configs/, then configs/vit/ (a, c)

  // Kept in this browser: the page opened again sorts by folder.
  cleanup();
  renderAt("/campaigns/vit", repository(files));
  window = await openSessions();
  list = await within(window).findByLabelText("Sessions");
  expect(await within(list).findByLabelText("Folder configs/vit")).toBeTruthy();

  fireEvent.click(within(window).getByRole("radio", { name: "Last edited" }));
  const pin = within(list).getByRole("button", { name: "Pin configs/vit/c.yaml" });
  await waitFor(() => expect(pin.hasAttribute("disabled")).toBe(false));
  fireEvent.click(pin);
  await waitFor(() => expect(names()).toEqual(["c", "b", "a"]));
});
