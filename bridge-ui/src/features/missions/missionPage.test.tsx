import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json, liveEventStream, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const PATH = "campaigns/vit/missions/sweep.yaml";
const MISSION = {
  name: "sweep",
  note: "learning rates for the small model",
  base: { config_file: "campaigns/vit/sessions/small.yaml" },
  after: ["pretrain-20261201T090000Z-0123456789ab"],
  jobs: {
    train: {
      recipes: [
        { name: "lr", overrides: [{ path: "session_config.max_iterations", value: 10 }],
          vary: [{ path: "optimizer.lr", values: [0.1, 0.01] }] },
        { name: "probe", from_mission: { id: "train-20261202T090000Z-0123456789ab" } },
      ],
    },
  },
};
const FILE: Model<"MissionFileView"> = { path: PATH, sha256: "s", text: "name: sweep\n", mission: MISSION, version: "v-now", generated_from: null,
  recipe_experiments: { train: [{ combinations: 2, combinations_run: 2, experiments: 2 }, { combinations: 1, combinations_run: 1, experiments: null }] } };
const CAMPAIGNS = [{ name: "vit", folder: "campaigns/vit", description: "", missions: [PATH], sessions: [] }];

function launch(id: string, created: string, version: string | null, overrides: Partial<Model<"Mission">> = {}): Model<"Mission"> {
  return {
    mission: id, created, host: { transport: "ssh", name: "cluster" }, launched_with_host: "cluster",
    batch_dir: `/scratch/${id}`, description: null, experiment_count: 2, status: "submitted", error: null,
    origin: "local", submitted_from: null, state: null, active: null, experiment_states: null, now: null,
    problem: null, observed_at: null, state_is_final: false, launch_notice: null, attempts: [], campaign: "vit", launched_file: PATH, file_now: PATH,
    mission_file_version: version, number: 1, version_number: version === null ? null : 1, one_session_file: null, kind: null, session_values: null, source_missions: [], trained_from: [], ...overrides,
  };
}

const LAUNCHES = [
  launch("sweep-new", "2026-12-03T09:00:00Z", "v-now", { number: 3, version_number: 2 }),
  launch("sweep-mid", "2026-12-02T09:00:00Z", "v-old", { number: 2 }),
  launch("sweep-old", "2026-12-01T09:00:00Z", "v-old"),
];

type Answer = (url: URL, sent: Sent) => Response | undefined;

const HOST = (name: string) => ({ name, transport: "ssh", scheduler: "slurm", problem: null });

/** The mission page's own requests answered (its file `file`, the hosts `hosts`); `more` answers the rest. */
function missionAnswers(launches: Model<"Mission">[], more: Answer = () => undefined, file = FILE, hosts = ["cluster"]): Answer {
  return (url, sent) => {
    if (url.pathname === `/api/v1/mission-files/${PATH}`) return json(file);
    // The bridge's observer of launch states: open, no host answers here.
    if (url.pathname === "/api/v1/launch-states/events") return liveEventStream().response;
    if (url.pathname === "/api/v1/campaigns") return json(CAMPAIGNS);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: hosts.map(HOST) });
    if (url.pathname === "/api/v1/missions" && url.searchParams.get("launched_file") === PATH) {
      return json({ items: launches, next_cursor: null, unreachable_hosts: [] });
    }
    return more(url, sent);
  };
}

function renderAt(path: string, answer: Answer) {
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
  return { ...bridge, router };
}

test("a mission's page says what its file runs, links its campaign and opens the builder to edit it", async () => {
  renderAt(`/missions/${PATH}?tab=file`, missionAnswers(LAUNCHES));

  expect(await screen.findByRole("heading", { name: "Mission · sweep" })).toBeTruthy();
  expect(screen.getByText("learning rates for the small model")).toBeTruthy();
  expect((await screen.findByRole("link", { name: "vit" })).getAttribute("href")).toBe("/campaigns/vit");
  expect(screen.getByRole("link", { name: "Edit mission" }).getAttribute("href")).toBe(`/missions/${PATH}?edit=true`);
  const runs = within(screen.getByRole("region", { name: "Mission summary" }));
  expect(runs.getByRole("link", { name: "campaigns/vit/sessions/small.yaml" }).getAttribute("href"))
    .toBe("/sessions/campaigns/vit/sessions/small.yaml");      // its canvas
  const job = within(runs.getByLabelText("Job train"));
  // A tree of what each job's recipes make, and how many experiments.
  const lr = within(job.getByLabelText("Recipe lr"));
  expect(lr.getByText("· 2 experiments")).toBeTruthy();
  const changes = within(lr.getByLabelText("Changes"));
  expect(changes.getByText("1 setting")).toBeTruthy();
  expect(changes.getByText("session_config.max_iterations")).toBeTruthy();
  expect(changes.getByText("10")).toBeTruthy();
  const varies = within(lr.getByLabelText("Varies"));
  expect(varies.getByText("2 values")).toBeTruthy();
  expect(varies.getByText("optimizer.lr")).toBeTruthy();
  expect([varies.getByText("0.1"), varies.getByText("0.01")].every(Boolean)).toBe(true);
  expect(within(job.getByLabelText("Recipe probe")).getByText("· one experiment per checkpoint analysed")).toBeTruthy();
  expect(runs.getByLabelText("Experiments in all").textContent).toContain("depends on the checkpoints analysed");
  expect(job.getByRole("link", { name: "train-20261202T090000Z-0123456789ab" }).getAttribute("href"))
    .toBe("/launches/train-20261202T090000Z-0123456789ab");
  expect(runs.getByRole("link", { name: "pretrain-20261201T090000Z-0123456789ab" })).toBeTruthy();
  expect(runs.getByText("Mission YAML")).toBeTruthy();
});

test("a mission's page is its summary, with launching it at its end, and its launches under its history", async () => {
  renderAt(`/missions/${PATH}?tab=file`, missionAnswers(LAUNCHES));

  // Launched, its file is the page's last part, launching it a box opened from its end; its launches are folded
  // under its history.
  const summary = await screen.findByRole("region", { name: "Mission summary" });
  const regions = screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
  expect(regions.filter((name) => ["Mission summary", "New launch", "Launches"].includes(name!)))
    .toEqual(["Mission summary"]);
  expect(within(summary).getByRole("button", { name: "Preview launch" })).toBeTruthy();
  // Each part says what it is: a short note, and more on its ⓘ.
  const parts = within(summary);
  expect(parts.getByRole("heading", { name: "Session file" })).toBeTruthy();
  expect(parts.getByText("The base session config for this mission.")).toBeTruthy();
  expect(parts.getByRole("heading", { name: "Jobs" })).toBeTruthy();
  expect(parts.getByText("The jobs under this mission.")).toBeTruthy();
  expect(parts.getByLabelText("About Jobs")).toBeTruthy();
  expect(within(parts.getByLabelText("Job train")).getByRole("heading", { name: "train" })).toBeTruthy();
  // A panel says what it is on its ⓘ.
  expect(screen.getByLabelText("About Mission summary")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /show the list/ }));
  expect(await screen.findByRole("region", { name: "Launches" })).toBeTruthy();
});

test("New launch, in a launched mission's header, brings its summary into view, as an address that names the file does", async () => {
  const brought: Element[] = [];
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    brought.push(this);
  });
  const toSummary = () => brought.some((element) => element.contains(screen.getByRole("region", { name: "Mission summary" })));
  try {
    renderAt(`/missions/${PATH}`, missionAnswers(LAUNCHES));
    await screen.findByRole("region", { name: "Mission summary" });
    expect(toSummary()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "New launch" }));
    expect(toSummary()).toBe(true);

    cleanup();
    brought.length = 0;
    renderAt(`/missions/${PATH}?tab=file`, missionAnswers(LAUNCHES));
    await screen.findByRole("region", { name: "Mission summary" });
    await waitFor(() => expect(toSummary()).toBe(true));
  } finally {
    scroll.mockRestore();
  }
});

test("a mission whose overview cannot be read still lists its launches, under its history", async () => {
  // The overview's own request is not answered here.
  renderAt(`/missions/${PATH}`, missionAnswers(LAUNCHES));

  const history = within(await screen.findByRole("region", { name: "Mission history" }));
  fireEvent.click(history.getByRole("button", { name: /show the list/ }));
  const table = await history.findByRole("table", { name: "Launches" });
  expect(within(table).getByRole("link", { name: "sweep-new" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Mission summary" })).toBeTruthy();
});

test("a mission's summary tags the file's version now, and lists the versions its launches ran", async () => {
  const bridge = renderAt(`/missions/${PATH}?tab=file`, missionAnswers(LAUNCHES));

  const version = within(await screen.findByLabelText("Mission file version"));
  expect(await version.findByText("v2 · current file")).toBeTruthy();
  fireEvent.click(version.getByRole("button", { name: "Version history" }));
  const versions = await screen.findByRole("table", { name: "Versions" });
  const rows = within(versions).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0]!.textContent);
  expect(rows).toEqual(["v2current file", "v1"]);
  fireEvent.click(within(versions).getByRole("button", { name: "Compare with the file now" }));
  // The newest launch of v1 stands for it.
  await waitFor(() => expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/missions/sweep-mid/mission-file/difference")).toBe(true));
});

test("a file edited since its last launch is tagged as not launched yet", async () => {
  renderAt(`/missions/${PATH}?tab=file`, missionAnswers(LAUNCHES, () => undefined, { ...FILE, version: "v-edited" }));

  expect(await within(await screen.findByLabelText("Mission file version")).findByText("not launched yet (edited since v2)")).toBeTruthy();
});

test("a mission's launches say the version of its file each ran, and whether that is the file now", async () => {
  renderAt(`/missions/${PATH}?tab=launches`, missionAnswers(LAUNCHES));

  const table = await screen.findByRole("table", { name: "Launches" });
  const row = (id: string) => within(within(table).getByRole("link", { name: id }).closest("tr")!);
  expect(row("sweep-old").getByText("v1")).toBeTruthy();
  expect(row("sweep-mid").getByText("v1")).toBeTruthy();
  expect(row("sweep-old").getByText("edited since")).toBeTruthy();
  expect(row("sweep-new").getByText("v2")).toBeTruthy();
  expect(row("sweep-new").getByText("current file")).toBeTruthy();
  expect(within(table).getByRole("link", { name: "sweep-new" }).getAttribute("href")).toBe("/launches/sweep-new");
});

test("a mission's launches come by their last attempt, and each says how many it has and when it was last resumed", async () => {
  const resumed: Model<"LaunchAttempt"> = {
    attempt: 2, kind: "resume", created: "2026-12-04T09:00:00Z", submitted_from: null, status: "submitted", error: null,
    tasks: {}, resources: {}, overrides: [],
  };
  renderAt(`/missions/${PATH}?tab=launches`, missionAnswers([LAUNCHES[0]!, LAUNCHES[1]!, { ...LAUNCHES[2]!, attempts: [resumed] }]));

  const table = await screen.findByRole("table", { name: "Launches" });
  const links = within(table).getAllByRole("link").map((link) => link.textContent);
  expect(links.filter((name) => name?.startsWith("sweep-"))).toEqual(["sweep-old", "sweep-new", "sweep-mid"]);
  const row = (id: string) => within(within(table).getByRole("link", { name: id }).closest("tr")!);
  const attempts = (id: string) => within(table).getByRole("link", { name: id }).closest("tr")!
    .querySelectorAll("td")[[...table.querySelectorAll("th")].findIndex((th) => th.textContent === "Attempts")]!.textContent;
  expect(attempts("sweep-old")).toMatch(/^2resumed .+ ago$/);
  expect(attempts("sweep-new")).toBe("1");
  expect(row("sweep-new").queryByText(/^resumed /)).toBeNull();
});

test("a mission page goes back to its campaign", async () => {
  renderAt(`/missions/${PATH}`, missionAnswers([]));
  expect((await screen.findByRole("link", { name: "Back to campaign vit" })).getAttribute("href")).toBe("/campaigns/vit");
});

test("a mission never launched says so", async () => {
  renderAt(`/missions/${PATH}`, missionAnswers([]));

  expect(await screen.findByText("Not launched yet")).toBeTruthy();
});

test("two launches' files are compared, the older first", async () => {
  const bridge = renderAt(`/missions/${PATH}?tab=launches`, missionAnswers(LAUNCHES, (url) => {
    if (url.pathname === "/api/v1/missions/sweep-old/mission-file/difference") {
      return json({
        left: { launch: "sweep-old", path: PATH, commit: "c1", version: "v-old", text: "a\n", problem: null },
        right: { launch: "sweep-new", path: PATH, commit: "c2", version: "v-now", text: "b\n", problem: null },
        same: false, difference: `--- ${PATH} (sweep-old)\n+++ ${PATH} (sweep-new)\n@@ -1 +1 @@\n-a\n+b\n`,
      });
    }
    return undefined;
  }));

  fireEvent.click(await screen.findByRole("checkbox", { name: "Pick sweep-new" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Pick sweep-old" }));
  fireEvent.click(screen.getByRole("button", { name: "Compare their files" }));

  const difference = await screen.findByLabelText("The file sweep-old and sweep-new ran");
  expect(difference.querySelector('[data-line="removed"]')?.textContent).toBe("-a");
  expect(difference.querySelector('[data-line="added"]')?.textContent).toBe("+b");
  const asked = bridge.asked.find((url) => url.pathname.endsWith("/mission-file/difference"))!;
  expect(asked.searchParams.get("compared_with")).toBe("sweep-new");
});

test("one launch's file is compared with the file now, or shown as it ran it", async () => {
  const bridge = renderAt(`/missions/${PATH}?tab=launches`, missionAnswers(LAUNCHES, (url) => {
    if (url.pathname === "/api/v1/missions/sweep-new/mission-file/difference") {
      const side = { path: PATH, commit: null, version: "v-now", text: "a\n", problem: null };
      return json({ left: { ...side, launch: "sweep-new", commit: "c2" }, right: { ...side, launch: null }, same: true, difference: "" });
    }
    if (url.pathname === "/api/v1/missions/sweep-new/mission-file") {
      return json({ launch: "sweep-new", path: PATH, commit: "c2", version: "v-now", text: "name: as it ran\n", problem: null });
    }
    return undefined;
  }));

  fireEvent.click(await screen.findByRole("checkbox", { name: "Pick sweep-new" }));
  fireEvent.click(screen.getByRole("button", { name: "Compare with the file now" }));
  expect(await screen.findByText("sweep-new and the file now are the same mission file version.")).toBeTruthy();
  const asked = bridge.asked.find((url) => url.pathname.endsWith("/mission-file/difference"))!;
  expect(asked.searchParams.has("compared_with")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Show the file it ran" }));
  expect((await screen.findByLabelText("The file sweep-new ran")).textContent).toContain("name: as it ran");
});

/** The box Preview launch opens, at the end of the mission's summary. */
async function openLaunch() {
  const summary = within(await screen.findByRole("region", { name: "Mission summary" }));
  fireEvent.click(summary.getByRole("button", { name: "Preview launch" }));
  return within(await screen.findByRole("dialog", { name: "New launch" }));
}

const PREPARED = {
  prepared: "p1", kind: "launch", mission: null, expires: "2026-12-06T12:10:00Z", warnings: [],
  summary: { kind: "launch", mission: null, session_file: null, mission_file: PATH, host: "cluster", experiments: ["train/lr/000"],
    would_do: ["submit 1 job on cluster"], copies: [] },
};
const STARTED = {
  operation: "op-1", kind: "launch", mission: null, state: "running", summary: PREPARED.summary,
  created: "2026-12-06T12:00:00Z", finished: null, cancel_requested: false, result: null, error: null, question: null,
};

test("a mission is launched from its page once a preview has no problem", async () => {
  let problems: Model<"ErrorProblem">[] = [{ message: `${PATH} is not committed`, kind: "launch_only", location: null }];
  const bridge = renderAt(`/missions/${PATH}`, missionAnswers([], (url) => {
    if (url.pathname === "/api/v1/mission-files/preview") {
      return json({ warnings: [], experiments: [], problems, code_from: "commit", snapshot: null, data_migration: null });
    }
    if (url.pathname === "/api/v1/operations/launch/prepare") return json(PREPARED);
    if (url.pathname === "/api/v1/operations/launch" || url.pathname === "/api/v1/operations/op-1") return json(STARTED);
    return undefined;
  }));
  const asked = (path: string) => bridge.sent.filter((item) => item.url.pathname === path);

  // Nothing is compiled until asked.
  await screen.findByRole("region", { name: "Mission summary" });
  expect(asked("/api/v1/mission-files/preview")).toHaveLength(0);

  // The box opens previewed.
  const launchIt = await openLaunch();
  const launchButton = () => launchIt.getByRole("button", { name: "Launch" }) as HTMLButtonElement;
  expect(await launchIt.findByText(`${PATH} is not committed`)).toBeTruthy();
  expect(launchButton().disabled).toBe(true);
  const body = asked("/api/v1/mission-files/preview")[0]!.body as Record<string, unknown>;
  expect(body.path).toBe(PATH);
  expect(body.mission).toEqual(MISSION);
  // A preview with a problem is not planned.
  expect(asked("/api/v1/operations/launch/prepare")).toHaveLength(0);

  problems = [];
  fireEvent.click(launchIt.getByRole("combobox", { name: "Launch host" }));
  fireEvent.click(await screen.findByRole("option", { name: "cluster", hidden: true }));
  expect(launchButton().disabled).toBe(true);           // a preview is of the choices it was asked with
  fireEvent.click(launchIt.getByRole("button", { name: "Preview again" }));
  await waitFor(() => expect(launchButton().disabled).toBe(false));

  // What launching would do is in the same box, and Launch runs it as shown: no second box to confirm in.
  expect(within(launchIt.getByRole("list", { name: "What it would do" })).getByText("submit 1 job on cluster")).toBeTruthy();
  expect(asked("/api/v1/operations/launch/prepare").at(-1)!.body).toEqual({ mission_file: PATH, host: "cluster" });
  fireEvent.click(launchButton());
  await waitFor(() => expect(asked("/api/v1/operations/launch").at(-1)?.body).toEqual({ prepared: "p1" }));
  // The launch is followed where it was started.
  expect(await launchIt.findByText("Launch plan")).toBeTruthy();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

test("Preview again reads the same choices anew: a problem fixed elsewhere is gone, and the launch is planned", async () => {
  let problems: Model<"ErrorProblem">[] = [{ message: `${PATH} is not committed`, kind: "launch_only", location: null }];
  renderAt(`/missions/${PATH}`, missionAnswers([], (url) => {
    if (url.pathname === "/api/v1/mission-files/preview") {
      return json({ warnings: [], experiments: [], problems, code_from: "commit", snapshot: null, data_migration: null });
    }
    if (url.pathname === "/api/v1/operations/launch/prepare") return json(PREPARED);
    return undefined;
  }));
  const launchIt = await openLaunch();
  expect(await launchIt.findByText(`${PATH} is not committed`)).toBeTruthy();

  problems = [];                                         // committed, in a terminal
  fireEvent.click(launchIt.getByRole("button", { name: "Preview again" }));

  await waitFor(() => expect((launchIt.getByRole("button", { name: "Launch" }) as HTMLButtonElement).disabled).toBe(false));
  expect(launchIt.queryByText(`${PATH} is not committed`)).toBeNull();
});

test("data this machine lacks is downloaded from the same box, and the launch is planned again once it is there", async () => {
  const download = {
    operation: "op-2", kind: "fetch-datasets", mission: null, state: "succeeded", created: "2026-12-06T12:00:00Z", finished: "2026-12-06T12:01:00Z",
    summary: { kind: "fetch-datasets", would_do: ["Download flowers into /local/flowers"] }, cancel_requested: false, result: null, error: null, question: null,
  };
  let here = false;
  const bridge = renderAt(`/missions/${PATH}`, missionAnswers([], (url) => {
    if (url.pathname === "/api/v1/mission-files/preview") {
      return json({ warnings: [], experiments: [], problems: [], code_from: "commit", snapshot: null, data_migration: null });
    }
    if (url.pathname === "/api/v1/operations/launch/prepare") {
      return here ? json(PREPARED) : json({ code: "dataset_fetch_required", message: "Review the missing data", problems: [] }, 409);
    }
    if (url.pathname === "/api/v1/operations/fetch-datasets/prepare") {
      return json({ prepared: "download-review", expires: "2026-12-06T12:00:00Z", summary: download.summary });
    }
    if (url.pathname === "/api/v1/operations/fetch-datasets") {
      here = true;
      return json(download);
    }
    if (url.pathname === "/api/v1/operations/op-2") return json(download);
    return undefined;
  }));
  const launchIt = await openLaunch();

  fireEvent.click(await launchIt.findByRole("button", { name: "Review downloads" }));
  expect(await launchIt.findByText("Download flowers into /local/flowers")).toBeTruthy();
  fireEvent.click(launchIt.getByRole("button", { name: "Download on this machine" }));

  await waitFor(() => expect((launchIt.getByRole("button", { name: "Launch" }) as HTMLButtonElement).disabled).toBe(false));
  expect(within(launchIt.getByRole("list", { name: "What it would do" })).getByText("submit 1 job on cluster")).toBeTruthy();
  expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/operations/launch")).toBe(false);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

test("a launch started in the box stays there: Preview again waits for a choice to change, then previews another launch", async () => {
  const bridge = renderAt(`/missions/${PATH}`, missionAnswers([], (url) => {
    if (url.pathname === "/api/v1/mission-files/preview") {
      return json({ warnings: [], experiments: [], problems: [], code_from: "commit", snapshot: null, data_migration: null });
    }
    if (url.pathname === "/api/v1/operations/launch/prepare") return json(PREPARED);
    if (url.pathname === "/api/v1/operations/launch" || url.pathname === "/api/v1/operations/op-1") return json(STARTED);
    return undefined;
  }));
  const launchIt = await openLaunch();
  const launchButton = () => launchIt.queryByRole<HTMLButtonElement>("button", { name: "Launch" });
  const again = () => launchIt.getByRole<HTMLButtonElement>("button", { name: "Preview again" });
  await waitFor(() => expect(launchButton()?.disabled).toBe(false));
  fireEvent.click(launchButton()!);

  // Followed in place: nothing of these choices is left to preview, and no second Launch of them is offered.
  expect(await launchIt.findByText(/Launched as shown/)).toBeTruthy();
  expect(again().disabled).toBe(true);
  expect(launchButton()).toBeNull();

  // Other choices are another launch: previewed when asked, with its own Launch.
  fireEvent.click(launchIt.getByRole("combobox", { name: "Launch host" }));
  fireEvent.click(await screen.findByRole("option", { name: "cluster", hidden: true }));
  expect(again().disabled).toBe(false);
  expect(launchButton()).toBeNull();                    // what is shown is still the launch started
  fireEvent.click(again());
  await waitFor(() => expect(launchButton()?.disabled).toBe(false));
  expect(bridge.sent.filter((item) => item.url.pathname === "/api/v1/operations/launch/prepare").at(-1)!.body)
    .toEqual({ mission_file: PATH, host: "cluster" });
});

test("a mission file with no jobs says there is nothing to launch, and asks for no preview", async () => {
  const bridge = renderAt(`/missions/${PATH}`, missionAnswers([], () => undefined, { ...FILE, mission: { ...MISSION, jobs: {} } }));
  const launchIt = await openLaunch();

  expect(launchIt.getByText(/no jobs yet, so there is nothing to launch/)).toBeTruthy();
  expect(launchIt.queryByRole("button", { name: "Launch" })).toBeNull();
  expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/mission-files/preview")).toBe(false);
});

/** Pick `option` in the select `select`, among its own options (each select's stay in the page). */
async function choose(select: HTMLElement, option: string): Promise<void> {
  fireEvent.click(select);
  await waitFor(() => expect(select.getAttribute("aria-controls")).toBeTruthy());
  const list = document.getElementById(select.getAttribute("aria-controls")!)!;
  fireEvent.click(await within(list).findByRole("option", { name: option, hidden: true }));
}

test("a job given another host is launched there, by itself, the other jobs together on the launch host", async () => {
  const twoJobs = { ...MISSION, after: [], jobs: { train: { recipes: [{ name: "lr" }] }, eval: { recipes: [{ name: "probe" }] } } };
  const bridge = renderAt(`/missions/${PATH}`, missionAnswers([], (url) => {
    if (url.pathname === "/api/v1/mission-files/preview") {
      return json({ warnings: [], experiments: [], problems: [], code_from: "commit", snapshot: null, data_migration: null });
    }
    if (url.pathname === "/api/v1/operations/launch/prepare") return json(PREPARED);
    if (url.pathname === "/api/v1/operations/launch" || url.pathname === "/api/v1/operations/op-1") return json(STARTED);
    return undefined;
  }, { ...FILE, mission: twoJobs }, ["cluster", "workstation"]));

  const launchIt = await openLaunch();
  const plan = () => launchIt.getByLabelText("What Launch makes").textContent;
  expect(plan()).toContain("One launch on the default host.");
  await choose(launchIt.getByRole("combobox", { name: "Launch host" }), "cluster");
  await waitFor(() => expect(plan()).toContain("One launch on cluster."));
  expect(launchIt.getByText("Hosts per job (all on cluster)")).toBeTruthy();

  await choose(launchIt.getByRole("combobox", { name: "Host for job eval" }), "workstation");
  await waitFor(() => expect(plan()).toContain("2 launches: train on cluster; eval on workstation."));
  expect(launchIt.getByText("Hosts per job (split across 2 hosts)")).toBeTruthy();
  const onCluster = () => launchIt.getByRole("button", { name: "Launch train on cluster" }) as HTMLButtonElement;
  const onWorkstation = () => launchIt.getByRole("button", { name: "Launch eval on workstation" }) as HTMLButtonElement;
  // What is shown is of the choices as they were previewed: one launch, held until previewed again.
  expect((launchIt.getByRole("button", { name: "Launch" }) as HTMLButtonElement).disabled).toBe(true);
  expect(launchIt.queryByRole("button", { name: "Launch train on cluster" })).toBeNull();

  // Each host's jobs are previewed and launched by themselves.
  fireEvent.click(launchIt.getByRole("button", { name: "Preview again" }));
  await waitFor(() => expect(onCluster().disabled).toBe(false));
  expect(launchIt.queryByRole("button", { name: "Launch" })).toBeNull();
  await waitFor(() => expect(onWorkstation().disabled).toBe(false));
  const previewed = bridge.sent.filter((item) => item.url.pathname === "/api/v1/mission-files/preview")
    .map((item) => item.body as { host: string; jobs?: string[] });
  expect(previewed.map(({ host, jobs }) => [host, jobs])).toEqual(expect.arrayContaining([["cluster", ["train"]], ["workstation", ["eval"]]]));
  // Each is planned as it is previewed, and launched by its own button.
  expect(bridge.sent.filter((item) => item.url.pathname === "/api/v1/operations/launch/prepare").map((item) => item.body))
    .toEqual(expect.arrayContaining([{ mission_file: PATH, host: "cluster", jobs: ["train"] }, { mission_file: PATH, host: "workstation", jobs: ["eval"] }]));
  fireEvent.click(onWorkstation());
  await waitFor(() => expect(bridge.sent.find((item) => item.url.pathname === "/api/v1/operations/launch")?.body).toEqual({ prepared: "p1" }));

  // Given back the launch host, it is launched with the others again.
  await choose(launchIt.getByRole("combobox", { name: "Host for job eval" }), "workstation");
  await waitFor(() => expect(plan()).toContain("One launch on cluster."));
});

test("remembered choices keep each job's host for the next visit", async () => {
  localStorage.clear();
  const twoJobs = { ...MISSION, after: [], jobs: { train: { recipes: [{ name: "lr" }] }, eval: { recipes: [{ name: "probe" }] } } };
  const answers = missionAnswers([], () => undefined, { ...FILE, mission: twoJobs }, ["cluster", "workstation"]);
  renderAt(`/missions/${PATH}`, answers);
  let launchIt = await openLaunch();
  fireEvent.click(launchIt.getByLabelText("Remember these choices"));
  await choose(launchIt.getByRole("combobox", { name: "Host for job eval" }), "workstation");
  await waitFor(() => expect(launchIt.getByLabelText("What Launch makes").textContent).toContain("eval on workstation"));
  cleanup();

  renderAt(`/missions/${PATH}`, answers);
  launchIt = await openLaunch();
  await waitFor(() => expect(launchIt.getByLabelText("What Launch makes").textContent)
    .toContain("2 launches: train on the default host; eval on workstation."));
  localStorage.clear();
});

test("the missions list has the regular and generated mission files, each with its launches in short", async () => {
  renderAt("/missions", (url) => {
    if (url.pathname === "/api/v1/mission-files") {
      return json({ items: [PATH, "campaigns/vit/missions/new.yaml"], generated_mission_files: ["campaigns/vit/sessions/small.yaml"] });
    }
    if (url.pathname === "/api/v1/configs") return json([{ path: "campaigns/vit/sessions/small.yaml", kind: "session" }]);
    if (url.pathname === "/api/v1/launched-files") {
      return json({
        items: [
          { path: PATH, launch_count: 3, newest: LAUNCHES[0] },
          { path: "campaigns/vit/sessions/small.yaml", launch_count: 1, newest: launch("small-1", "2026-12-01T09:00:00Z", null) },
          { path: "missions/removed.yaml", launch_count: 2, newest: launch("removed-1", "2026-11-01T09:00:00Z", null) },
        ],
      });
    }
    return undefined;
  });

  const missions = await screen.findByLabelText("Missions");
  const card = (path: string) => within(within(missions).getByLabelText(`Mission ${path}`));
  expect(await card(PATH).findByText("3 launches", { exact: false })).toBeTruthy();
  expect(card(PATH).getByRole("link", { name: /ago|sweep-new/ }).getAttribute("href")).toBe("/launches/sweep-new");
  expect(card("campaigns/vit/missions/new.yaml").getByText("Not launched yet")).toBeTruthy();
  expect(card("campaigns/vit/missions/new.yaml").queryByText("generated")).toBeNull();
  // A session file launched by itself: its generated mission file, in the same list.
  const generated = card("campaigns/vit/sessions/small.yaml");
  expect(generated.getByText("generated")).toBeTruthy();
  expect(generated.getByText("1 launch", { exact: false })).toBeTruthy();
  expect(generated.getByRole("link", { name: "small" }).getAttribute("href")).toBe("/missions/campaigns/vit/sessions/small.yaml");
  const gone = within(screen.getByLabelText("Launched from files no longer in the repository"));
  expect(gone.getByText("missions/removed.yaml")).toBeTruthy();
  expect(gone.getByText("2 launches", { exact: false })).toBeTruthy();
});

const SESSION_FILE = "campaigns/vit/sessions/small.yaml";
const GENERATED: Model<"MissionFileView"> = {
  path: SESSION_FILE, sha256: "g", text: "name: small\njobs: {}\n", mission: { name: "small", jobs: {} }, version: "v-session",
  generated_from: SESSION_FILE, recipe_experiments: {},
};

/** A generated mission file's page: its file `GENERATED`, launched as `launches`; `more` answers the rest. */
function generatedAnswers(launches: Model<"Mission">[], more: Answer = () => undefined): Answer {
  return (url, sent) => {
    if (url.pathname === `/api/v1/mission-files/${SESSION_FILE}`) return json(GENERATED);
    if (url.pathname === "/api/v1/launch-states/events") return liveEventStream().response;
    if (url.pathname === "/api/v1/campaigns") return json(CAMPAIGNS);
    if (url.pathname === `/api/v1/configs/${SESSION_FILE}`) return json({ path: SESSION_FILE, sources: [{ path: SESSION_FILE, sha256: "s" }] });
    if (url.pathname === "/api/v1/missions" && url.searchParams.get("launched_file") === SESSION_FILE) {
      return json({ items: launches, next_cursor: null, unreachable_hosts: [] });
    }
    return more(url, sent);
  };
}

test("a generated mission file's page says its session file, edits that and launches it by itself", async () => {
  renderAt(`/missions/${SESSION_FILE}?tab=file`, generatedAnswers([launch("small-1", "2026-12-03T09:00:00Z", "v-session", { launched_file: SESSION_FILE })]));

  expect(await screen.findByText("generated")).toBeTruthy();
  const from = screen.getByLabelText("Generated from");
  expect(within(from).getByRole("link", { name: SESSION_FILE })).toBeTruthy();
  const summary = within(screen.getByRole("region", { name: "Mission summary" }));
  expect(summary.getByRole("link", { name: "Edit session file" }).getAttribute("href")).toBe(`/configs/${SESSION_FILE}`);
  expect(summary.getByRole("link", { name: "Save as a mission file" }).getAttribute("href"))
    .toBe(`/missions/new?from=${encodeURIComponent(SESSION_FILE)}&openedFrom=mission`);
  expect(summary.queryByRole("link", { name: "Edit mission" })).toBeNull();
  expect(summary.getByText("Generated mission YAML")).toBeTruthy();
  // Launching it: the session file launched by itself, asked its choices.
  const launchIt = within(summary.getByRole("group", { name: "Launching it" }));
  expect(await launchIt.findByRole("button", { name: "Launch" })).toBeTruthy();
  expect(launchIt.queryByLabelText("What Launch makes")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /show the list/ }));
  expect(await screen.findByRole("link", { name: "small-1" })).toBeTruthy();
});

test("the launches of an analysis session file's mission each say what they analysed, with its results", async () => {
  const trained = "train-20261220T090000Z-0123456789ab";
  const analysis = (id: string, created: string, count: number) => launch(id, created, "v-session",
    { launched_file: SESSION_FILE, one_session_file: SESSION_FILE, source_missions: [trained], experiment_count: count });
  renderAt(`/missions/${SESSION_FILE}?tab=launches`, generatedAnswers([
    analysis("small-2", "2026-12-26T09:00:00Z", 2), analysis("small-1", "2026-12-24T09:00:00Z", 1)]));

  // One mission (the session file's), two launches of it: each row names the training launch and how much of it.
  const table = within(await screen.findByRole("table", { name: "Launches" }));
  expect(table.getByRole("columnheader", { name: "Analysed" })).toBeTruthy();
  const rows = table.getAllByRole("row").slice(1);
  expect(rows.map((row) => /· (\d+ checkpoints?) ·/.exec(row.textContent ?? "")?.[1])).toEqual(["2 checkpoints", "1 checkpoint"]);
  expect(within(rows[0]!).getByRole("link", { name: `Analysed launch ${trained}` }).getAttribute("href")).toBe(`/launches/${trained}`);
  const results = new URL(within(rows[0]!).getByRole("link", { name: `The results of small-2 on ${trained}` }).getAttribute("href")!, "http://x");
  expect(results.pathname).toBe(`/launches/${trained}/analysis/results`);
  expect([results.searchParams.get("file"), JSON.parse(results.searchParams.get("launches")!)]).toEqual([SESSION_FILE, ["small-2"]]);
});

test("a mission whose launches analyse nothing has no column for it", async () => {
  renderAt(`/missions/${SESSION_FILE}?tab=launches`, generatedAnswers([launch("small-1", "2026-12-03T09:00:00Z", "v-session", { launched_file: SESSION_FILE })]));
  const table = within(await screen.findByRole("table", { name: "Launches" }));
  expect(table.queryByRole("columnheader", { name: "Analysed" })).toBeNull();
});

test("a generated mission file is not opened in the builder: its page says to edit the session file", async () => {
  renderAt(`/missions/${SESSION_FILE}?edit=true`, generatedAnswers([]));

  const notice = within(await screen.findByLabelText("Generated mission file"));
  expect(notice.getByText(SESSION_FILE)).toBeTruthy();
  expect(notice.getByRole("link", { name: "Edit session file" }).getAttribute("href")).toBe(`/configs/${SESSION_FILE}`);
  expect(notice.getByRole("link", { name: /Back to its mission page/ }).getAttribute("href")).toBe(`/missions/${SESSION_FILE}`);
});

test("the file a generated mission's launch ran is the mission file it generated, then its session file as it was", async () => {
  renderAt(`/missions/${SESSION_FILE}?tab=launches`, generatedAnswers([launch("small-1", "2026-12-03T09:00:00Z", "v-session", { launched_file: SESSION_FILE })], (url) => {
    if (url.pathname === "/api/v1/missions/small-1/mission-file") {
      return json({ launch: "small-1", path: SESSION_FILE, commit: "c1", version: "v-session", text: "sessions: []\n", problem: null,
        generated_from: SESSION_FILE, generated_mission_file: "name: small\njobs:\n  run: {}\n" });
    }
    return undefined;
  }));

  fireEvent.click(await screen.findByRole("checkbox", { name: "Pick small-1" }));
  fireEvent.click(screen.getByRole("button", { name: "Show the file it ran" }));
  expect((await screen.findByLabelText("The file small-1 ran")).textContent).toContain("run: {}");
  expect(screen.getByLabelText("The session file small-1 generated it from").textContent).toContain("sessions: []");
});

test("a job's recipes are a tree: each varied setting with its values, the combinations counted", async () => {
  const sweep = { ...MISSION, after: [], jobs: { job_0: { per_experiment: { gpus: 2 }, recipes: [{
    name: "imagenet_pretraining_tiny",
    overrides: [{ component: "data_manager", path: "num_workers", value: 8 }, { path: "session_config.note", remove: true }],
    vary: [{ component: "data_manager", path: "batch_size", values: [256, 512] },
      { component: "optimizer", path: "optimizer.kwargs.lr", values: [0.005, 0.001, 0.0001] }],
  }] } } };
  renderAt(`/missions/${PATH}?tab=file`, missionAnswers(LAUNCHES, undefined, { ...FILE, mission: sweep,
    recipe_experiments: { job_0: [{ combinations: 6, combinations_run: 6, experiments: 6 }] } }));

  const job = within(await screen.findByLabelText("Job job_0"));
  expect(job.getByLabelText("Experiments of job_0").textContent).toBe("· 1 recipe · 6 experiments");
  const recipe = within(within(job.getByLabelText("Recipes of job_0")).getByLabelText("Recipe imagenet_pretraining_tiny"));
  expect(recipe.getByText("the session file above")).toBeTruthy();
  const varies = within(recipe.getByLabelText("Varies"));
  expect(varies.getByText("2 × 3 = 6 combinations")).toBeTruthy();
  const rows = varies.getAllByRole("listitem").map((item) => item.textContent);
  expect(rows).toEqual(["data_manager: batch_size256512", "optimizer: optimizer.kwargs.lr0.0050.0010.0001"]);
  const changes = within(recipe.getByLabelText("Changes"));
  expect(changes.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "data_manager: num_workers=8", "session_config.noteremoved"]);
});

test("a recipe that runs some of its combinations says how many, and by which rules", async () => {
  const sweep = { ...MISSION, after: [], jobs: { job_0: { recipes: [{
    name: "tiny", config_files: ["a.yaml", "b.yaml"],
    vary: [{ component: "data_manager", path: "batch_size", values: [256, 512] },
      { component: "optimizer", path: "optimizer.kwargs.lr", values: [0.005, 0.001, 0.0001] }],
    selection_rules: { select_only_with: [{ "data_manager:batch_size": 256 }],
      skip_combinations_with: [{ "data_manager:batch_size": 256, "optimizer:optimizer.kwargs.lr": 0.005 }] },
  }] } } };
  renderAt(`/missions/${PATH}?tab=file`, missionAnswers(LAUNCHES, undefined, { ...FILE, mission: sweep,
    recipe_experiments: { job_0: [{ combinations: 6, combinations_run: 2, experiments: 4 }] } }));

  const job = within(await screen.findByLabelText("Job job_0"));
  expect(job.getByLabelText("Experiments of job_0").textContent).toBe("· 1 recipe · 4 experiments");
  expect(screen.getByLabelText("Experiments in all").textContent).toBe("4 experiments in 1 job.");
  const recipe = within(within(job.getByLabelText("Recipes of job_0")).getByLabelText("Recipe tiny"));
  expect(recipe.getByText("2 × 3 = 6 combinations, 2 of them run")).toBeTruthy();
  expect(within(recipe.getByLabelText("Chooses")).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "only withdata_manager: batch_size = 256",
    "not withdata_manager: batch_size = 256 and optimizer: optimizer.kwargs.lr = 0.005"]);
});

test("each launch in a mission's list is numbered as the overview numbers it, oldest first, and links to it lit there", async () => {
  renderAt(`/missions/${PATH}?tab=launches`, missionAnswers(LAUNCHES));

  const table = await screen.findByRole("table", { name: "Launches" });
  const row = (id: string) => within(within(table).getByRole("link", { name: id }).closest("tr")!);
  const first = row("sweep-old").getByRole("link", { name: "Launch #1 on the overview" });
  const last = row("sweep-new").getByRole("link", { name: "Launch #3 on the overview" });

  const lit = (link: HTMLElement) => new URL(link.getAttribute("href")!, "http://here");
  expect(lit(first).pathname).toBe(`/missions/${PATH}`);
  expect(lit(first).searchParams.get("tab")).toBe("overview");
  expect(lit(first).searchParams.get("launch")).toBe("sweep-old");
  expect(lit(last).searchParams.get("launch")).toBe("sweep-new");
});
