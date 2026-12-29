/** A campaign's launches: at once as last observed, then as their hosts answer. */
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { event, json, liveEventStream, message } from "../../api/testing";
import { routeTree } from "../../app/router";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const launch = (mission: string, more: object = {}) => ({
  mission, status: "submitted", created: new Date(Date.now() - 3 * 3600_000).toISOString(), host: null, launched_with_host: "box",
  batch_dir: null, description: null, experiment_count: 2, error: null, origin: "local", submitted_from: null, now: null, problem: null,
  observed_at: null, state_is_final: false,
  attempts: [], campaign: "vit", source_missions: [], state: null, active: null, experiment_states: null, ...more,
});
/** A launch as the fake bridge lists it (only its `mission` is read here). */
type Launch = { mission: string } & Record<string, unknown>;
const IDS = ["a", "b", "c"];
const OBSERVED = [
  launch("a", { state: "running", active: true, experiment_states: { running: 1, done: 1 } }),
  launch("b", { state: "failed", active: false, experiment_states: { failed: 2 } }),
  launch("c", { problem: "cannot read box: no route" }),
];

/** What the fake bridge was asked, in order. */
let asked: URL[] = [];
beforeEach(() => { asked = []; });

/** By session path, by mission: the values its experiments have there (`session_values`). */
type SessionValues = Record<string, Record<string, unknown[] | null>>;

/** What the bridge's observer does: no host answers (`silent`), every launch listed was asked at once
 * (`answered`), or its stream is refused (the response). */
type Hosts = "silent" | "answered" | (() => Response);

/** Opens a campaign's launches (`panel`: the right panel's, every launch): `GET /missions` says
 * `listed`, each as last observed. `answer(rows)`: a host answered, and the list now says `rows`;
 * `fail(problem)`: the observer's round failed. */
async function openLaunches({ listed = IDS.map((id) => launch(id)), hosts = "silent", panel = false, sessionValues = {} }: {
  listed?: Launch[]; hosts?: Hosts; panel?: boolean; sessionValues?: SessionValues;
} = {}) {
  let rows = listed;
  let answers = 0;
  const streams: ReturnType<typeof liveEventStream>[] = [];
  const said = (missions: string[]) => {
    answers += 1;
    return message("events", `c${answers}`, {
      events: [event("launch.states_observed", answers, { host: "box", missions, problem: null })], reset: false,
    });
  };
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
    void init;
    asked.push(url);
    if (url.pathname === "/api/v1/launch-states/events") {
      if (typeof hosts === "function") return hosts();
      const stream = liveEventStream();
      streams.push(stream);
      if (hosts === "answered") stream.send(said(rows.map((row) => row.mission)));
      return stream.response;
    }
    if (url.pathname === "/api/v1/missions/session-paths") return json({ warnings: [], paths: Object.keys(sessionValues) });
    const path = url.searchParams.get("session_path");
    if (url.pathname === "/api/v1/missions" && path) {
      const items = rows.map((row) => ({ ...row, session_values: sessionValues[path]?.[row.mission] ?? null }));
      return json({ items, next_cursor: null, warnings: [], unreachable_hosts: [] });
    }
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/r" });
    if (url.pathname === "/api/v1/campaigns/vit") {
      return json({ name: "vit", description: "", folder: "campaigns/vit", missions: [], sessions: [], shared_components: [], other_files: [], problem: null });
    }
    if (url.pathname === "/api/v1/missions") return json({ items: rows, next_cursor: null, warnings: [], unreachable_hosts: [] });
    return json({ items: [], files: [], references: [], warnings: [], next_cursor: null });
  }) as typeof fetch;
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/campaigns/vit"] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", fetcher), token: "t", fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  if (panel) {
    const right = await screen.findByRole("navigation", { name: "right tool windows" });
    fireEvent.click(within(right).getByRole("button", { name: "All launches" }));
  } else {
    fireEvent.click(await screen.findByRole("tab", { name: "Launches" }));
  }
  return {
    answer: (now: Launch[]) => {
      rows = now;
      for (const stream of streams) stream.send(said(now.map((row) => row.mission)));
    },
    fail: (problem: string) => {
      answers += 1;
      for (const stream of streams) {
        stream.send(message("events", `c${answers}`, {
          events: [event("launch.observing_failed", answers, { problem })], reset: false,
        }));
      }
    },
  };
}

/** The launches of a state, on a campaign's page. */
const section = async (name: string) => within(await screen.findByRole("region", { name }));

/** Opens a file's launches in a state; those not running start closed. */
function expand(state: ReturnType<typeof within>, file: string) {
  fireEvent.click(state.getByRole("button", { name: new RegExp(`^${file} \\(`), expanded: false }));
}

test("those running are apart from those that are not, each with its state, experiments and time", async () => {
  await openLaunches({ listed: OBSERVED, hosts: "answered" });
  const running = within((await section("Running or queued")).getByRole("table", { name: "a" }));
  expect(running.getByRole("link", { name: "a" })).toBeTruthy();
  expect(running.getByText("1 running, 1 done")).toBeTruthy();
  expect(running.getByText("3 hours ago")).toBeTruthy();
  const ended = await section("Not running");
  expand(ended, "b");
  expect(ended.getByRole("link", { name: "b" })).toBeTruthy();
  expect(ended.getByText("failed")).toBeTruthy();
  const unknown = await section("Unknown state");
  expand(unknown, "c");
  expect(unknown.getByText("not known")).toBeTruthy();
});

test("the launches show before their hosts answer: those never observed as being asked", async () => {
  await openLaunches();
  expect(await screen.findByLabelText("Loading launch states")).toBeTruthy();
  const asking = await section("Loading");
  for (const id of IDS) expand(asking, id);
  expect(asking.getAllByText("Loading…")).toHaveLength(3);
  expect(screen.queryByRole("region", { name: "Unknown state" })).toBeNull();
});

test("a launch shows its last observed state at once, with how long ago, until its host answers", async () => {
  const observed = launch("a", { state: "running", active: true, observed_at: new Date(Date.now() - 5 * 60_000).toISOString() });
  const opened = await openLaunches({ listed: [observed] });

  const running = await section("Running or queued");
  expect(running.getByText("running")).toBeTruthy();
  expect(running.getByText("updated 5 minutes ago")).toBeTruthy();
  expect(running.getByLabelText("Loading state")).toBeTruthy();

  opened.answer([{ ...observed, observed_at: new Date().toISOString() }]);
  await waitFor(() => expect(screen.queryByLabelText("Loading launch states")).toBeNull());
  expect(running.queryByText(/^updated /)).toBeNull();
  expect(running.queryByLabelText("Loading state")).toBeNull();
});

test("a launch whose state is final is not shown as being asked", async () => {
  const ended = launch("b", { state: "failed", active: false, state_is_final: true, observed_at: new Date(Date.now() - 86_400_000).toISOString() });
  await openLaunches({ listed: [ended] });

  const notRunning = await section("Not running");
  expand(notRunning, "b");
  expect(notRunning.getByText("failed")).toBeTruthy();
  expect(notRunning.queryByLabelText("Loading state")).toBeNull();
  expect(notRunning.queryByText(/^updated /)).toBeNull();
  expect(screen.queryByLabelText("Loading launch states")).toBeNull();
});

test("a launch whose host cannot be read now keeps its last observed state, said as such", async () => {
  const observed = launch("a", { state: "running", active: true, observed_at: new Date(Date.now() - 3600_000).toISOString(),
    problem: "cannot read box: no route" });
  await openLaunches({ listed: [observed], hosts: "answered" });

  const running = await section("Running or queued");
  expect(await running.findByLabelText("State unavailable")).toBeTruthy();
  expect(running.getByText("running")).toBeTruthy();
  expect(running.getByText("updated 1 hour ago")).toBeTruthy();
});

test("a round of asking that failed is said, and the launches stay as last observed until the next answers", async () => {
  const observed = launch("a", { state: "running", active: true, observed_at: new Date(Date.now() - 60_000).toISOString() });
  const opened = await openLaunches({ listed: [observed] });
  const running = await section("Running or queued");

  opened.fail("OSError: the receipts cannot be read");
  expect(await screen.findByText(/Could not load launch states: OSError: the receipts cannot be read/)).toBeTruthy();
  expect(running.getByText("running")).toBeTruthy();

  opened.answer([observed]);
  await waitFor(() => expect(screen.queryByText(/Could not load launch states/)).toBeNull());
});

test("states that cannot be asked for leave the launches", async () => {
  await openLaunches({ hosts: () => json({ code: "failed", message: "no hosts file", problems: [] }, 400) });
  expect(await screen.findByText("no hosts file")).toBeTruthy();
  const unknown = await section("Unknown state");
  expand(unknown, "a");
  expect(unknown.getByRole("link", { name: "a" })).toBeTruthy();
});

test("a launch still submitting is launching, apart from the ended, before and after its host answers", async () => {
  const launching = launch("a", { status: "submitting", state: "launching", active: true });
  await openLaunches({ listed: [launching], hosts: "answered" });
  expect((await section("Running or queued")).getByText("launching")).toBeTruthy();
});

test("a campaign's launches in a state are grouped by the file each was launched from", async () => {
  const from = (mission: string, launched_file: string | null, more: object = {}) => launch(mission, { launched_file, ...more });
  const rows = [
    from("main-20261207T055733Z-f7c9461b0868", "campaigns/vit/pretraining/main.yaml", { state: "running", active: true }),
    from("main-20261207T054936Z-d1f52a2a6a3b", "campaigns/vit/pretraining/main.yaml", { state: "failed", active: false }),
    from("main-20261207T054737Z-5feffd407a59", "campaigns/vit/pretraining/main.yaml", { state: "interrupted", active: false }),
    // The same name in another folder is another file.
    from("main-20261207T053142Z-201d4544215e", "campaigns/vit/finetuning/main.yaml", { state: "succeeded", active: false }),
    // A receipt that records no file: grouped by the name its ID starts with.
    from("demo-20261207T050000Z-0123456789ab", null, { state: "succeeded", active: false }),
  ];
  await openLaunches({ listed: rows, hosts: "answered" });

  const running = await section("Running or queued");
  const group = running.getByRole("button", { name: /^main\.yaml \(1\)/, expanded: true });
  expect(within(group).getByText("campaigns/vit/pretraining · vit")).toBeTruthy();
  expect(running.getByRole("link", { name: rows[0]!.mission })).toBeTruthy();

  const ended = await section("Not running");
  const groups = ended.getAllByRole("button", { expanded: false }).map((button) => button.textContent);
  expect(groups).toEqual([
    "main.yaml (2)campaigns/vit/pretraining · vit",
    "main.yaml (1)campaigns/vit/finetuning · vit",
    "demo (1)vit",
  ]);
  fireEvent.click(ended.getByRole("button", { name: /^main\.yaml \(2\)/ }));
  const failed = within(ended.getByRole("table", { name: "main.yaml" }));
  expect(failed.getByRole("link", { name: rows[1]!.mission })).toBeTruthy();
  expect(failed.getByRole("link", { name: rows[2]!.mission })).toBeTruthy();
});

test("the right panel groups launches by state first and then by mission", async () => {
  const current = launch("demo-20261204T110000Z-0123456789ab", { active: true, state: "running" });
  const alsoRunning = launch("demo-20261204T103000Z-0123456789ac", { active: true, state: "running" });
  const failed = launch("demo-20261204T100000Z-abcdef012345", { active: false, state: "failed" });
  const completed = launch("demo-20261204T090000Z-abcdef012346", { active: false, state: "succeeded" });
  const other = launch("other-20261204T100000Z-abcdef012345");
  await openLaunches({ listed: [current, alsoRunning, failed, completed, other], hosts: "answered", panel: true });

  const panel = within(await screen.findByRole("region", { name: "All launches" }));
  const running = within(await panel.findByRole("region", { name: "Running (2)" }));
  for (const name of ["Failed (1)", "Completed (1)", "Unknown state (1)"]) {
    fireEvent.click(await panel.findByRole("button", { name, expanded: false }));
  }
  const failures = within(panel.getByRole("region", { name: "Failed (1)" }));
  const finished = within(panel.getByRole("region", { name: "Completed (1)" }));
  const unknown = within(panel.getByRole("region", { name: "Unknown state (1)" }));
  expect(unknown.getByRole("button", { name: /^other \(1\)/ })).toBeTruthy();
  fireEvent.click(running.getByRole("button", { name: /^demo \(2\)/ }));
  fireEvent.click(failures.getByRole("button", { name: /^demo \(1\)/ }));
  fireEvent.click(finished.getByRole("button", { name: /^demo \(1\)/ }));
  expect((await running.findByRole("link", { name: current.mission })).getAttribute("href")).toBe(`/launches/${current.mission}`);
  expect(await running.findByRole("link", { name: alsoRunning.mission })).toBeTruthy();
  expect(await failures.findByRole("link", { name: failed.mission })).toBeTruthy();
  expect(await finished.findByRole("link", { name: completed.mission })).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Running (2)", expanded: true }));
  expect(panel.getByRole("button", { name: "Running (2)", expanded: false })).toBeTruthy();
  expect(panel.queryByRole("link", { name: current.mission })).toBeNull();
  expect(failures.getByRole("link", { name: failed.mission })).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Running (2)", expanded: false }));
  expect(await running.findByRole("link", { name: current.mission })).toBeTruthy();
});

test("an expanded group stays open as a host's answer updates its count", async () => {
  // As last observed: both queued.
  const current = launch("a", { state: "queued", active: true });
  const other = launch("b", { state: "queued", active: true });
  const opened = await openLaunches({ listed: [current, other], panel: true });
  const panel = within(await screen.findByRole("region", { name: "All launches" }));
  fireEvent.click(await panel.findByRole("button", { name: "Queued (2)", expanded: false }));

  opened.answer([{ ...current, state: "running" }, other]);

  expect(await panel.findByRole("button", { name: "Queued (1)", expanded: true })).toBeTruthy();
  expect(panel.getByRole("button", { name: "Running (1)", expanded: true })).toBeTruthy();
});

test("a campaign's launches in a state can be grouped by a value their experiments' sessions have", async () => {
  const rows = ["now", "same", "longer", "both", "old"].map((id) => launch(id, id === "now"
    ? { state: "running", active: true } : { state: "failed", active: false }));
  const iterations = { now: [100], same: [100], longer: [200], both: [100, 200], old: null };
  await openLaunches({ listed: rows, hosts: "answered",
    sessionValues: { "session_config.max_iterations": iterations, "session_config.rng_seed": {} } });

  fireEvent.click(await screen.findByRole("radio", { name: "Session value" }));
  const path = await screen.findByRole("combobox", { name: "Session path" });
  fireEvent.change(path, { target: { value: "session_config.max_iterations" } });
  fireEvent.keyDown(path, { key: "Enter" });

  const running = await section("Running or queued");
  expect(await running.findByRole("button", { name: /^100 \(1\)/, expanded: true })).toBeTruthy();
  const ended = await section("Not running");
  expect(ended.getAllByRole("button", { expanded: false }).map((button) => button.textContent)).toEqual([
    "100 (1)",
    "200 (1)",
    "varies (1)100, 200",
    "not recorded (1)launched before launches recorded their sessions",
  ]);
  expand(ended, "varies");
  expect(ended.getByRole("link", { name: "both" })).toBeTruthy();
  // The places offered are the campaign's; the launches are asked with the one chosen.
  expect(asked.some((url) => url.pathname === "/api/v1/missions/session-paths" && url.searchParams.get("campaign") === "vit")).toBe(true);
  expect(asked.some((url) => url.searchParams.get("session_path") === "session_config.max_iterations")).toBe(true);

  // Back to files.
  fireEvent.click(screen.getByRole("radio", { name: "File" }));
  expect(await (await section("Not running")).findByRole("button", { name: /^same \(1\)/ })).toBeTruthy();
});

test("a launch with some experiments done and others failed is partly failed: a group of its own between Failed and Completed", async () => {
  const failed = launch("demo-20261204T100000Z-abcdef012345", { active: false, state: "failed" });
  const partly = launch("demo-20261204T095000Z-abcdef012347", { active: false, state: "partly_failed" });
  const completed = launch("demo-20261204T090000Z-abcdef012346", { active: false, state: "succeeded" });
  await openLaunches({ listed: [completed, partly, failed], hosts: "answered", panel: true });

  const panel = within(await screen.findByRole("region", { name: "All launches" }));
  await panel.findByRole("button", { name: "Partly failed (1)", expanded: false });
  const groups = panel.getAllByRole("button").map((button) => button.textContent ?? "").filter((name) => /^(Failed|Partly failed|Completed) \(/.test(name));
  expect(groups).toEqual(["Failed (1)", "Partly failed (1)", "Completed (1)"]);
  fireEvent.click(panel.getByRole("button", { name: "Partly failed (1)" }));
  const group = within(panel.getByRole("region", { name: "Partly failed (1)" }));
  fireEvent.click(group.getByRole("button", { name: /^demo \(1\)/ }));
  expect(await group.findByRole("link", { name: partly.mission })).toBeTruthy();
});
