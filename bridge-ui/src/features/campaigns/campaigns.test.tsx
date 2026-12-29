import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { type Campaign, campaignOf, type ConfigFile, lengthLabel, MISSIONS_NOT_KNOWN, MIXED_MISSIONS, missionTabOf, missionTabs, newAnalysisMissionPath, newMissionPath, usedBy } from "./campaigns";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

function campaign(name: string, extra: Partial<Campaign> = {}): Campaign {
  return { name, description: "", folder: `campaigns/${name}`, problem: null, sessions: [], missions: [], shared_components: [], ...extra };
}

function file(path: string, kind: string): ConfigFile {
  return { path, kind, problem: null, session_type: kind === "session" ? "training" : null, modified: null,
    runs_session_types: kind === "mission" ? ["training"] : null, declared_name: null };
}

describe("campaigns as the control room shows them", () => {
  const campaigns = [campaign("vit"), campaign("vit-large")];

  it("put a mission in the tab of the session type it runs, by what it runs, not where it is", () => {
    const files = [{ ...file("campaigns/vit/missions/launch-analysis/a.yaml", "mission"), runs_session_types: ["training"] },
      { ...file("m/both.yaml", "mission"), runs_session_types: ["analysis", "training"] }, file("s/probe.yaml", "session")];
    expect(missionTabOf("campaigns/vit/missions/launch-analysis/a.yaml", files, false)).toBe("training");
    expect(missionTabOf("m/both.yaml", files, false)).toBe(MIXED_MISSIONS);
    expect(missionTabOf("s/probe.yaml", files, true)).toBe("training");          // a session launched alone: its own
    expect(missionTabOf("not/in/the/graph.yaml", files, false)).toBe(MISSIONS_NOT_KNOWN);
    // Training first, then the other types, one no longer listed, then Mixed and Not known when any.
    expect(missionTabs(["analysis", "training"], ["probing", "training", MIXED_MISSIONS])).toEqual([
      { value: "training", count: 1 }, { value: "analysis", count: 0 }, { value: "probing", count: 1 },
      { value: MIXED_MISSIONS, count: 1 }]);
  });

  it("place a file in the campaign whose folder holds it", () => {
    expect(campaignOf(campaigns, "campaigns/vit-large/sessions/a.yaml")?.name).toBe("vit-large");
    expect(campaignOf(campaigns, "campaigns/vit/sessions/a.yaml")?.name).toBe("vit");
    expect(campaignOf(campaigns, "configs/a.yaml")).toBeNull();
  });

  it("put a new mission in its session's campaign", () => {
    expect(newMissionPath(campaigns, "campaigns/vit/sessions/a.yaml", "sweep")).toBe("campaigns/vit/missions/sweep.yaml");
    expect(newMissionPath(campaigns, "configs/a.yaml", "sweep")).toBe("missions/sweep.yaml");
  });

  it("put a new analysis of a launch in a file of its own, in its session's campaign's launch-analysis folder", () => {
    const at = new Date("2026-12-10T14:30:05.123Z");
    expect(newAnalysisMissionPath(campaigns, "campaigns/vit/sessions/probe.yaml", "probe", "train-20261129T090000Z-0123456789ab", at))
      .toBe("campaigns/vit/missions/launch-analysis/probe-train-20261210T143005Z.yaml");
    // A session in no campaign: the repository's missions folder; an older launch ID is its own name.
    expect(newAnalysisMissionPath(campaigns, "configs/probe.yaml", "probe", "old-launch", at))
      .toBe("missions/launch-analysis/probe-old-launch-20261210T143005Z.yaml");
    // Opened a second later, another file: never in an earlier one's way.
    expect(newAnalysisMissionPath(campaigns, "configs/probe.yaml", "probe", "old-launch", new Date("2026-12-10T14:30:06Z")))
      .not.toBe(newAnalysisMissionPath(campaigns, "configs/probe.yaml", "probe", "old-launch", at));
  });

  it("say what uses a shared component: the sessions including it and the missions running those", () => {
    const files = [file("s.yaml", "session"), file("t.yaml", "session"), file("m.yaml", "mission"), file("f.yaml", "fragment"),
      file("shared.yaml", "fragment")];
    const references = [
      { source: "f.yaml", target: "shared.yaml", relation: "includes", at: null },
      { source: "s.yaml", target: "f.yaml", relation: "includes", at: null },
      { source: "m.yaml", target: "s.yaml", relation: "runs", at: null },
      { source: "t.yaml", target: "other.yaml", relation: "includes", at: null },
    ];
    expect(usedBy(files, references, "shared.yaml")).toEqual(["m.yaml", "s.yaml"]);
    expect(usedBy(files, references, "other.yaml")).toEqual(["t.yaml"]);
  });

  it("offer each run length by its unit", () => {
    expect(lengthLabel("max_iterations")).toEqual({ choice: "by iterations", input: "Iterations" });
    expect(lengthLabel("epochs")).toEqual({ choice: "by epochs", input: "Epochs" });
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

const VIT = campaign("vit", {
  description: "how ViTs scale",
  sessions: ["campaigns/vit/sessions/small.yaml"],
  missions: ["campaigns/vit/missions/sweep.yaml"],
  shared_components: ["campaigns/vit/shared-components/optimizer.yaml"],
});

const GRAPH = {
  files: [file("campaigns/vit/sessions/small.yaml", "session"), file("campaigns/vit/missions/sweep.yaml", "mission"),
    file("campaigns/vit/shared-components/optimizer.yaml", "fragment"), file("shared-components/data.yaml", "fragment"),
    file("configs/old.yaml", "session")],
  references: [
    { source: "campaigns/vit/sessions/small.yaml", target: "campaigns/vit/shared-components/optimizer.yaml", relation: "includes", at: null },
    { source: "campaigns/vit/missions/sweep.yaml", target: "campaigns/vit/sessions/small.yaml", relation: "runs", at: null },
  ],
  problems: [],
};

function repository() {
  const made: string[] = [];
  return (url: URL, sent: Sent): Response | undefined => {
    if (url.pathname === "/api/v1/campaigns" && sent.method === "POST") {
      const body = sent.body as { name: string };
      if (body.name === "vit") return json({ code: "invalid", message: "the campaign vit exists already", problems: [] }, 422);
      made.push(body.name);
      return json({ path: `campaigns/${body.name}/campaign.yaml`, sha256: "a" }, 201);
    }
    if (url.pathname === "/api/v1/campaigns") return json([VIT, ...made.map((name) => campaign(name))]);
    if (url.pathname === "/api/v1/campaigns/vit") return json(VIT);
    if (url.pathname.startsWith("/api/v1/campaigns/")) return json(campaign(url.pathname.split("/").at(-1)!));
    if (url.pathname === "/api/v1/outside-campaigns")
      return json({ shared_components: ["shared-components/data.yaml"], in_no_campaign: ["configs/old.yaml"] });
    if (url.pathname === "/api/v1/config-graph") return json(GRAPH);
    if (url.pathname === "/api/v1/configs/campaigns/vit/shared-components/optimizer.yaml") {
      const scalar = (text: string, tag: string) => ({ kind: "scalar", text, tag, origin: null });
      return json({ path: "campaigns/vit/shared-components/optimizer.yaml", sha256: "o", text: "", sources: [], problems: [],
        session: { kind: "mapping", entries: [{ key: "optimizer", node: { kind: "mapping", entries: [{ key: "lr", node: scalar("0.1", "float") }] } }] },
        components: [{ instance: "optimizer", component: "adam", path: ["optimizer"] }] });
    }
    if (url.pathname === "/api/v1/missions")
      return json({ items: url.searchParams.get("campaign") === "vit" ? [{ mission: "vit-1", status: "running" }] : [],
        next_cursor: null, warnings: [], unreachable_hosts: [] });
    const move = { campaign: "vit", moves: [{ source: "configs/old.yaml", destination: "campaigns/vit/sessions/old.yaml" }],
      rewritten: [], would_write: [], problems: [], movable: true };
    if (url.pathname === "/api/v1/campaign-moves/plan") return json(move);
    if (url.pathname === "/api/v1/campaign-moves") return json(move, 201);
    return undefined;
  };
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("the campaigns page shows each campaign, the repository's shared components, and the files in none", async () => {
  renderAt("/campaigns", repository());
  const card = await screen.findByLabelText("Campaign vit");
  expect(within(card).getByText("how ViTs scale")).toBeTruthy();
  expect(within(card).getByText("1 missions")).toBeTruthy();
  const data = await screen.findByLabelText("Shared file shared-components/data.yaml");
  expect(within(data).getByRole("link", { name: "data" }).getAttribute("href")).toBe("/component-files/shared-components/data.yaml");
  expect(within(data).getByText("Unused")).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "configs/old.yaml" })).toBeTruthy();
});

test("New campaign makes one and opens it, or says why not", async () => {
  const { router, sent } = renderAt("/campaigns", repository());
  fireEvent.click(await screen.findByRole("button", { name: "New campaign" }));
  const dialog = await screen.findByRole("dialog", { name: "New campaign" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "vit" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
  expect(await within(dialog).findByText("the campaign vit exists already")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "data" } });
  fireEvent.change(within(dialog).getByLabelText("Description"), { target: { value: "which data helps" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/campaigns/data"));
  expect(sent.filter((item) => item.url.pathname === "/api/v1/campaigns" && item.method === "POST").at(-1)!.body).toEqual({ name: "data", description: "which data helps" });
});

test("files in no campaign are moved into one after their move is planned", async () => {
  const { sent } = renderAt("/campaigns", repository());
  fireEvent.click(await screen.findByRole("checkbox", { name: "configs/old.yaml" }));
  const move = screen.getByRole("button", { name: "Move" });
  expect(move.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByPlaceholderText("pick a campaign"));
  fireEvent.click(await screen.findByRole("option", { name: "vit", hidden: true }));
  fireEvent.click(screen.getByRole("button", { name: "Plan the move" }));
  expect(await screen.findByText("configs/old.yaml → campaigns/vit/sessions/old.yaml")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  expect(await screen.findByText("moved 1 file(s) into vit; nothing is committed")).toBeTruthy();
  expect(sent.filter((item) => item.url.pathname === "/api/v1/campaign-moves").at(-1)!.body).toEqual({
    paths: ["configs/old.yaml"],
    campaign: "vit",
  });
});

test("a campaign's page has its missions, shared components with what uses them, and launches", async () => {
  const { router } = renderAt("/campaigns/vit", repository());
  expect(await screen.findByText("how ViTs scale")).toBeTruthy();
  const missions = await screen.findByLabelText("Mission files");
  expect(within(missions).getByRole("link", { name: /sweep/ }).getAttribute("href")).toBe("/missions/campaigns/vit/missions/sweep.yaml");

  fireEvent.click(screen.getByRole("tab", { name: /^Shared/ }));
  const shared = await screen.findByLabelText("Shared components");
  // Each file: its name (its canvas), its components (the canvas at each), what uses it when asked.
  const file = await within(shared).findByLabelText("Shared file campaigns/vit/shared-components/optimizer.yaml");
  expect(within(file).getByRole("link", { name: "optimizer" }).getAttribute("href"))
    .toBe("/component-files/campaigns/vit/shared-components/optimizer.yaml");
  const listed = await within(file).findByLabelText("Its components");
  expect(within(listed).getByText("adam")).toBeTruthy();
  expect(within(listed).getByRole("link", { name: /^optimizer/ }).getAttribute("href"))
    .toBe("/components/optimizer/campaigns/vit/shared-components/optimizer.yaml");
  expect(within(file).queryByText("lr: 0.1")).toBeNull();
  expect(within(file).queryByRole("link", { name: "campaigns/vit/sessions/small.yaml" })).toBeNull();
  fireEvent.click(within(file).getByRole("button", { name: "Show usage (2)" }));
  expect(within(file).getByRole("link", { name: "campaigns/vit/sessions/small.yaml" })).toBeTruthy();
  // The filter leaves the files with a match; the global ones are a tab of their own.
  fireEvent.change(within(shared).getByLabelText("Filter shared components"), { target: { value: "sgd" } });
  await waitFor(() => expect(within(shared).queryByLabelText(/^Shared file campaigns/)).toBeNull());
  fireEvent.change(within(shared).getByLabelText("Filter shared components"), { target: { value: "" } });
  fireEvent.click(within(shared).getByRole("tab", { name: /^Global components/ }));
  expect(await within(shared).findByLabelText("Shared file shared-components/data.yaml")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "Launches" }));
  const launches = await screen.findByLabelText("Launched from this campaign");
  fireEvent.click(await within(launches).findByRole("button", { name: /^vit-1 \(1\)/ }));
  expect(await within(launches).findByRole("link", { name: "vit-1" })).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: /^Missions/ }));
  fireEvent.click(await screen.findByRole("button", { name: "New mission" }));
  const dialog = await screen.findByRole("dialog", { name: "New mission" });
  fireEvent.click(await within(dialog).findByRole("button", { name: "campaigns/vit/sessions/small.yaml" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Build it" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/missions/new"));
  expect(router.state.location.search).toEqual({ from: "campaigns/vit/sessions/small.yaml", openedFrom: "campaign" });
});

test("a campaign's missions are its mission files and those generated from its session files", async () => {
  const answer = repository();
  renderAt("/campaigns/vit", (url, sent) => {
    if (url.pathname === "/api/v1/mission-files") {
      // One generated from this campaign's session file; one from a file of no campaign.
      return json({ items: ["campaigns/vit/missions/sweep.yaml"], generated_mission_files: ["campaigns/vit/sessions/small.yaml", "configs/old.yaml"] });
    }
    return answer(url, sent);
  });

  const missions = within(await screen.findByLabelText("Mission files"));
  const generated = within(await missions.findByLabelText("Mission campaigns/vit/sessions/small.yaml"));
  expect(generated.getByRole("link", { name: "small" }).getAttribute("href")).toBe("/missions/campaigns/vit/sessions/small.yaml");
  expect(generated.getByText("generated")).toBeTruthy();
  expect(within(missions.getByLabelText("Mission campaigns/vit/missions/sweep.yaml")).queryByText("generated")).toBeNull();
  expect(missions.queryByLabelText("Mission configs/old.yaml")).toBeNull();
  expect(screen.getByRole("tab", { name: /^Missions/ }).textContent).toContain("2");
});

test("a campaign's missions are in tabs by the session types they run, Mixed and Not known only when any", async () => {
  const answer = repository();
  const mission = (path: string, runs: string[] | null): ConfigFile => ({ ...file(path, "mission"), runs_session_types: runs });
  const paths = ["sweep", "probe", "both", "broken"].map((name) => `campaigns/vit/missions/${name}.yaml`);
  renderAt("/campaigns/vit", (url, sent) => {
    if (url.pathname === "/api/v1/campaigns/vit") return json({ ...VIT, missions: paths });
    if (url.pathname === "/api/v1/session-types") return json(["analysis", "training"]);
    if (url.pathname === "/api/v1/config-graph") {
      return json({ ...GRAPH, files: [...GRAPH.files.filter((item) => item.kind !== "mission"),
        mission(paths[0]!, ["training"]), mission(paths[1]!, ["analysis"]), mission(paths[2]!, ["analysis", "training"]),
        mission(paths[3]!, null)] });
    }
    return answer(url, sent);
  });
  const tabs = within(await screen.findByRole("tablist", { name: "Missions by session type" }));
  await waitFor(() => expect(tabs.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Training1", "Analysis1", "Mixed1", "Not known1"]));
  const missions = within(screen.getByLabelText("Mission files"));
  expect(missions.getByLabelText(`Mission ${paths[0]}`)).toBeTruthy();
  expect(missions.queryByLabelText(`Mission ${paths[1]}`)).toBeNull();
  fireEvent.click(tabs.getByRole("tab", { name: /^Analysis/ }));
  expect(await missions.findByLabelText(`Mission ${paths[1]}`)).toBeTruthy();
  expect(missions.queryByLabelText(`Mission ${paths[0]}`)).toBeNull();
  fireEvent.click(tabs.getByRole("tab", { name: /^Mixed/ }));
  expect(await missions.findByLabelText(`Mission ${paths[2]}`)).toBeTruthy();
  fireEvent.click(tabs.getByRole("tab", { name: /^Not known/ }));
  expect(await missions.findByLabelText(`Mission ${paths[3]}`)).toBeTruthy();
});

test("a campaign page opens the tab its address names, and keeps the tab it shows in its address", async () => {
  const { router } = renderAt("/campaigns/vit?tab=sessions", repository());
  await waitFor(() => expect(screen.getByRole("tab", { name: /^Sessions/ }).getAttribute("aria-selected")).toBe("true"));
  fireEvent.click(screen.getByRole("tab", { name: /^Shared/ }));
  await waitFor(() => expect(router.state.location.search).toEqual({ tab: "shared" }));
  fireEvent.click(screen.getByRole("tab", { name: /^Missions/ }));
  await waitFor(() => expect(router.state.location.search).toEqual({}));
});

test("a campaign's shared file is shared globally once its plan is reviewed, with the files picked to move with it", async () => {
  const optim = "campaigns/vit/shared-components/optimizer.yaml";
  const extra = "campaigns/vit/shared-components/warm.yaml";
  const answer = repository();
  const { sent } = renderAt("/campaigns/vit?tab=shared", (url, request) => {
    if (url.pathname === "/api/v1/campaigns/vit") return json({ ...VIT, shared_components: [optim, extra] });
    const paths = (request.body as { paths?: string[] } | undefined)?.paths ?? [];
    const plan = {
      campaign: null, moves: paths.map((path) => ({ source: path, destination: path.replace("campaigns/vit/", "") })),
      rewritten: [{ file: "campaigns/vit/sessions/small.yaml", old: "../shared-components/optimizer.yaml", new: "../../../shared-components/optimizer.yaml" }],
      would_write: [], problems: paths.length === 1 ? [{ message: `${optim} includes warm.yaml: move them together`, code: "invalid", location: null }] : [],
      movable: paths.length > 1,
    };
    if (url.pathname === "/api/v1/shared-file-moves/plan") return json(plan);
    if (url.pathname === "/api/v1/shared-file-moves") return json(plan, 201);
    return answer(url, request);
  });
  const card = await screen.findByLabelText(`Shared file ${optim}`);
  fireEvent.click(within(card).getByRole("button", { name: "Share globally" }));
  const dialog = await screen.findByRole("dialog", { name: `Share globally: ${optim}` });
  expect(await within(dialog).findByText(/move them together/)).toBeTruthy();
  const move = within(dialog).getByRole("button", { name: "Move" });
  expect(move.hasAttribute("disabled")).toBe(true);
  fireEvent.click(within(dialog).getByLabelText("Move with"));
  fireEvent.click(await screen.findByRole("option", { name: extra, hidden: true }));
  expect(await within(dialog).findByText(`${extra} → shared-components/warm.yaml`)).toBeTruthy();
  await waitFor(() => expect(move.hasAttribute("disabled")).toBe(false));
  fireEvent.click(move);
  await waitFor(() => expect(sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/shared-file-moves")?.body)
    .toEqual({ paths: [optim, extra], level: "repository", campaign: null }));
  // The global tab's files come into this campaign.
  fireEvent.click(screen.getByRole("tab", { name: /^Global components/ }));
  const global = await screen.findByLabelText("Shared file shared-components/data.yaml");
  expect(within(global).getByRole("button", { name: "Bring into campaign vit" })).toBeTruthy();
});

test("a shared file card lists six of its components, the rest on Show more", async () => {
  const path = "campaigns/vit/shared-components/optimizer.yaml";
  const names = ["a", "b", "c", "d", "e", "f", "g"];
  const answer = repository();
  renderAt("/campaigns/vit?tab=shared", (url, request) => url.pathname === `/api/v1/configs/${path}`
    ? json({ path, sha256: "o", text: "", sources: [], problems: [],
      session: { kind: "mapping", entries: names.map((key) => ({ key, node: { kind: "mapping", entries: [] } })) },
      components: names.map((name) => ({ instance: name, component: "adam", path: [name] })) })
    : answer(url, request));
  const card = await screen.findByLabelText(`Shared file ${path}`);
  const listed = await within(card).findByLabelText("Its components");
  expect(within(listed).getAllByRole("link")).toHaveLength(6);
  fireEvent.click(within(listed).getByRole("button", { name: "Show more (1)" }));
  expect(within(listed).getAllByRole("link")).toHaveLength(7);
  fireEvent.click(within(listed).getByRole("button", { name: "Hide" }));
  expect(within(listed).getAllByRole("link")).toHaveLength(6);
});

test("a shared file card tags each component with its category, and none it cannot tell", async () => {
  const path = "campaigns/vit/shared-components/optimizer.yaml";
  const answer = repository();
  const adam = { name: "adam", kind: "stateful_resource", origin: "framework", config_schema: {}, summary: "", group: "resources",
    implementation: "x.adam", session_types: ["training"], description: null, reads: [], writes: [], activates: [], singleton: false,
    rank_zero_only: false, deprecated: null, dependencies: [] };
  renderAt("/campaigns/vit?tab=shared", (url, request) => url.pathname === `/api/v1/configs/${path}`
    ? json({ path, sha256: "o", text: "", sources: [], problems: [],
      session: { kind: "mapping", entries: ["optimizer", "mystery"].map((key) => ({ key, node: { kind: "mapping", entries: [] } })) },
      components: [{ instance: "optimizer", component: "adam", path: ["optimizer"] }, { instance: "mystery", component: "unknown_class", path: ["mystery"] }] })
    : url.pathname === "/api/v1/catalog/components" ? json([adam]) : answer(url, request));
  const card = await screen.findByLabelText(`Shared file ${path}`);
  const listed = await within(card).findByLabelText("Its components");
  const row = (name: string) => within(listed).getByRole("link", { name: new RegExp(`^${name}`) });
  await waitFor(() => expect(within(row("optimizer")).getByText("resource")).toBeTruthy());
  expect(within(row("mystery")).queryByText(/^(step|hook|resource)$/)).toBeNull();
});

test("a mission's card lists the sessions it runs, each opening its canvas", async () => {
  renderAt("/campaigns/vit", repository());
  const card = within(await screen.findByLabelText("Mission campaigns/vit/missions/sweep.yaml"));
  const runs = within(await card.findByLabelText("Sessions it runs"));
  expect(runs.getByRole("link", { name: "campaigns/vit/sessions/small.yaml" }).getAttribute("href"))
    .toBe("/sessions/campaigns/vit/sessions/small.yaml");
});

test("a campaign's missions are newest edit first, or by name when asked", async () => {
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const missions = ["campaigns/vit/missions/alpha.yaml", "campaigns/vit/missions/beta.yaml", "campaigns/vit/missions/gamma.yaml"];
  const answer = repository();
  renderAt("/campaigns/vit", (url, sent) => {
    if (url.pathname === "/api/v1/campaigns/vit") return json({ ...VIT, missions });
    if (url.pathname === "/api/v1/config-graph") {
      return json({ ...GRAPH, files: [...GRAPH.files, { ...file(missions[0]!, "mission"), modified: hoursAgo(40) },
        { ...file(missions[1]!, "mission"), modified: hoursAgo(2) }, file(missions[2]!, "mission")] });
    }
    if (url.pathname === "/api/v1/mission-files") return json({ items: missions, generated_mission_files: [] });
    return answer(url, sent);
  });
  fireEvent.click(await screen.findByRole("tab", { name: /^Missions/ }));
  const list = within(await screen.findByLabelText("Mission files"));
  const order = () => list.getAllByLabelText(/^Mission campaigns/).map((card) => card.getAttribute("aria-label")!.slice("Mission ".length));
  // Newest first; one whose edit time is not known last.
  await waitFor(() => expect(order()).toEqual([missions[1], missions[0], missions[2]]));
  fireEvent.click(screen.getByRole("radio", { name: "Name" }));
  expect(order()).toEqual(missions);
});

test("a mission's card is titled by the mission's name, not its file's, and its name orders it", async () => {
  // Files named after their base sessions; each mission named otherwise (one gives no name).
  const missions = ["campaigns/vit/missions/a_session.yaml", "campaigns/vit/missions/b_session.yaml",
    "campaigns/vit/missions/c_session.yaml"];
  const answer = repository();
  renderAt("/campaigns/vit", (url, sent) => {
    if (url.pathname === "/api/v1/campaigns/vit") return json({ ...VIT, missions });
    if (url.pathname === "/api/v1/config-graph") {
      return json({ ...GRAPH, files: [...GRAPH.files, { ...file(missions[0]!, "mission"), declared_name: "zeta_sweep" },
        { ...file(missions[1]!, "mission"), declared_name: "alpha_probe" }, file(missions[2]!, "mission")] });
    }
    if (url.pathname === "/api/v1/mission-files") return json({ items: missions, generated_mission_files: [] });
    return answer(url, sent);
  });
  fireEvent.click(await screen.findByRole("tab", { name: /^Missions/ }));
  const list = within(await screen.findByLabelText("Mission files"));
  const card = within(await list.findByLabelText(`Mission ${missions[0]}`));
  expect(card.getByRole("link", { name: "zeta_sweep" }).getAttribute("href")).toBe(`/missions/${missions[0]}`);
  expect(card.queryByRole("link", { name: "a_session" })).toBeNull();
  expect(card.getByText(missions[0]!, { selector: "p" })).toBeTruthy();      // its file under its name
  // One that gives no name: its file's.
  expect(within(list.getByLabelText(`Mission ${missions[2]}`)).getByRole("link", { name: "c_session" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Name" }));
  const order = () => list.getAllByLabelText(/^Mission campaigns/).map((item) => item.getAttribute("aria-label")!.slice("Mission ".length));
  expect(order()).toEqual([missions[1], missions[2], missions[0]]);   // alpha_probe, c_session, zeta_sweep
});

test("a campaign's launches grouped by their mission file link up to that mission's overview", async () => {
  const file = "campaigns/vit/missions/sweep.yaml";
  const answer = repository();
  renderAt("/campaigns/vit", (url, sent) => (url.pathname === "/api/v1/missions"
    ? json({ items: [{ mission: "vit-2", status: "running", campaign: "vit", launched_file: file, file_now: file }],
      next_cursor: null, warnings: [], unreachable_hosts: [] })
    : answer(url, sent)));

  fireEvent.click(await screen.findByRole("tab", { name: "Launches" }));
  const launches = await screen.findByLabelText("Launched from this campaign");
  const up = await within(launches).findByRole("link", { name: `The overview of mission ${file}` });

  expect(up.getAttribute("href")).toBe(`/missions/${file}?tab=overview`);
});
