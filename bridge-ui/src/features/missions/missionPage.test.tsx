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
const FILE: Model<"MissionFileView"> = { path: PATH, sha256: "s", text: "name: sweep\n", mission: MISSION, version: "v-now" };
const CAMPAIGNS = [{ name: "vit", folder: "campaigns/vit", description: "", missions: [PATH], sessions: [] }];

function launch(id: string, created: string, version: string | null, overrides: Partial<Model<"Mission">> = {}): Model<"Mission"> {
  return {
    mission: id, created, host: { transport: "ssh", name: "cluster" }, launched_with_host: "cluster",
    batch_dir: `/scratch/${id}`, description: null, experiment_count: 2, status: "submitted", error: null,
    origin: "local", submitted_from: null, state: null, active: null, experiment_states: null, now: null,
    problem: null, launch_notice: null, attempts: [], campaign: "vit", launched_file: PATH,
    mission_file_version: version, session_values: null, source_missions: [], ...overrides,
  };
}

const LAUNCHES = [
  launch("sweep-new", "2026-12-03T09:00:00Z", "v-now"),
  launch("sweep-mid", "2026-12-02T09:00:00Z", "v-old"),
  launch("sweep-old", "2026-12-01T09:00:00Z", "v-old"),
];

type Answer = (url: URL, sent: Sent) => Response | undefined;

/** The mission page's own requests answered; `more` answers the rest. */
function missionAnswers(launches: Model<"Mission">[], more: Answer = () => undefined): Answer {
  return (url, sent) => {
    if (url.pathname === `/api/v1/mission-files/${PATH}`) return json(FILE);
    if (url.pathname === "/api/v1/campaigns") return json(CAMPAIGNS);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [{ name: "cluster", transport: "ssh", scheduler: "slurm", problem: null }] });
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
  renderAt(`/missions/${PATH}`, missionAnswers(LAUNCHES));

  expect(await screen.findByRole("heading", { name: "Mission · sweep" })).toBeTruthy();
  expect(screen.getByText("learning rates for the small model")).toBeTruthy();
  expect((await screen.findByRole("link", { name: "vit" })).getAttribute("href")).toBe("/campaigns/vit");
  expect(screen.getByRole("link", { name: "Edit mission" }).getAttribute("href")).toBe(`/missions/${PATH}?edit=true`);
  const runs = within(screen.getByRole("region", { name: "What it runs" }));
  expect(runs.getByRole("link", { name: "campaigns/vit/sessions/small.yaml" }).getAttribute("href"))
    .toBe("/configs/campaigns/vit/sessions/small.yaml");
  const job = within(runs.getByLabelText("Job train"));
  // Said in words: what each job's recipes make, and how many experiments.
  const lr = within(job.getByLabelText("Recipe lr"));
  expect(lr.getByText("(2 experiments):", { exact: false })).toBeTruthy();
  expect(lr.getByText(", with 1 setting changed, varying optimizer.lr over 0.1, 0.01", { exact: false })).toBeTruthy();
  expect(within(job.getByLabelText("Recipe probe")).getByText("one experiment per checkpoint analysed", { exact: false })).toBeTruthy();
  expect(runs.getByLabelText("Experiments in all").textContent).toContain("depends on the checkpoints analysed");
  expect(job.getByRole("link", { name: "train-20261202T090000Z-0123456789ab" }).getAttribute("href"))
    .toBe("/launches/train-20261202T090000Z-0123456789ab");
  expect(runs.getByRole("link", { name: "pretrain-20261201T090000Z-0123456789ab" })).toBeTruthy();
  expect(screen.getByText("Mission YAML")).toBeTruthy();
});

test("a mission's launches say the version of its file each ran, and whether that is the file now", async () => {
  renderAt(`/missions/${PATH}`, missionAnswers(LAUNCHES));

  const table = await screen.findByRole("table", { name: "Launches" });
  const row = (id: string) => within(within(table).getByRole("link", { name: id }).closest("tr")!);
  expect(row("sweep-old").getByText("v1")).toBeTruthy();
  expect(row("sweep-mid").getByText("v1")).toBeTruthy();
  expect(row("sweep-old").getByText("edited since")).toBeTruthy();
  expect(row("sweep-new").getByText("v2")).toBeTruthy();
  expect(row("sweep-new").getByText("current file")).toBeTruthy();
  expect(within(table).getByRole("link", { name: "sweep-new" }).getAttribute("href")).toBe("/launches/sweep-new");
});

test("a mission never launched says so", async () => {
  renderAt(`/missions/${PATH}`, missionAnswers([]));

  expect(await screen.findByText("not launched yet")).toBeTruthy();
});

test("two launches' files are compared, the older first", async () => {
  const bridge = renderAt(`/missions/${PATH}`, missionAnswers(LAUNCHES, (url) => {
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
  const bridge = renderAt(`/missions/${PATH}`, missionAnswers(LAUNCHES, (url) => {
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
  expect(await screen.findByText("sweep-new and the file now are the same version of the file.")).toBeTruthy();
  const asked = bridge.asked.find((url) => url.pathname.endsWith("/mission-file/difference"))!;
  expect(asked.searchParams.has("compared_with")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Show the file it ran" }));
  expect((await screen.findByLabelText("The file sweep-new ran")).textContent).toContain("name: as it ran");
});

test("a mission is launched from its page once a preview has no problem", async () => {
  let problems: Model<"ErrorProblem">[] = [{ message: `${PATH} is not committed`, kind: "launch_only", location: null }];
  const bridge = renderAt(`/missions/${PATH}`, missionAnswers([], (url) => {
    if (url.pathname === "/api/v1/mission-files/preview") {
      return json({ warnings: [], experiments: [], problems, code_from: "commit", snapshot: null, data_migration: null });
    }
    return undefined;
  }));

  const launchIt = within(await screen.findByRole("region", { name: "Launch it" }));
  const launchButton = () => launchIt.getByRole("button", { name: "Launch" }) as HTMLButtonElement;
  expect(launchButton().disabled).toBe(true);
  // Nothing is compiled until asked.
  expect(bridge.sent.some((item) => item.url.pathname === "/api/v1/mission-files/preview")).toBe(false);

  fireEvent.click(launchIt.getByRole("button", { name: "Preview launch" }));
  expect(await launchIt.findByText(`${PATH} is not committed`)).toBeTruthy();
  expect(launchButton().disabled).toBe(true);
  const body = bridge.sent.find((item) => item.url.pathname === "/api/v1/mission-files/preview")!.body as Record<string, unknown>;
  expect(body.path).toBe(PATH);
  expect(body.mission).toEqual(MISSION);

  problems = [];
  fireEvent.click(launchIt.getByRole("combobox", { name: "Launch host" }));
  fireEvent.click(await screen.findByRole("option", { name: "cluster", hidden: true }));
  expect(launchButton().disabled).toBe(true);           // a preview is of the choices it was asked with
  fireEvent.click(launchIt.getByRole("button", { name: "Preview launch" }));
  await waitFor(() => expect(launchButton().disabled).toBe(false));
});

test("the missions list says each file's launches in short, and the other files launched from", async () => {
  renderAt("/missions", (url) => {
    if (url.pathname === "/api/v1/mission-files") return json({ items: [PATH, "campaigns/vit/missions/new.yaml"] });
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
  const line = (path: string) => within(within(missions).getByRole("link", { name: path }).parentElement!);
  expect(await line(PATH).findByText("3 launches", { exact: false })).toBeTruthy();
  expect(line(PATH).getByRole("link", { name: /ago|sweep-new/ }).getAttribute("href")).toBe("/launches/sweep-new");
  expect(line("campaigns/vit/missions/new.yaml").getByText("not launched yet")).toBeTruthy();
  const sessions = within(await screen.findByLabelText("Session files launched by themselves"));
  expect(sessions.getByText("campaigns/vit/sessions/small.yaml")).toBeTruthy();
  const gone = within(screen.getByLabelText("Launched from files no longer in the repository"));
  expect(gone.getByText("missions/removed.yaml")).toBeTruthy();
  expect(gone.getByText("2 launches", { exact: false })).toBeTruthy();
});
