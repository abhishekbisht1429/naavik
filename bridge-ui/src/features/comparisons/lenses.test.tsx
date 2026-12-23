import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { overviewAnswer } from "../missions/overview/overviewTesting";
import { agreed, type ConfigCompared, hoursText, lensColumns, lensFacts, type Records, recordText } from "./lenses";
import { cellText } from "./LensTable";
import { comparisonQuery, comparisonSearch, hasSources, targetsOf } from "./search";

afterEach(cleanup);

const [A, B, C] = ["experiment:sweep-1/probes/lr/000", "experiment:sweep-1/probes/lr/001", "experiment:sweep-2/probes/lr/000"];

const value = (given: unknown, kind: string | null = "vary", more: object = {}) => ({
  value: given, present: true, default: false,
  origin: kind === null ? null : { kind, file: "batch.yaml", at: "jobs.probes.recipes[0].vary[0]", as_written: null }, ...more,
});
const ABSENT = { value: null, present: false, default: false, origin: null };

/** A and B are one configuration (seeds 1 and 2); C has another lr, the default warmup, and a scheduler of its own. */
const CONFIG: ConfigCompared = {
  experiments: [A, B, C], groups: [[A, B], [C]],
  components: [
    { name: "optimizer", implementation: "torch.optim.SGD", present: [true, true, true] },
    { name: "scheduler", implementation: "naavik.Cosine", present: [false, false, true] },
  ],
  varying: [
    { component: "optimizer", path: ["kwargs", "lr"], address: "optimizer: optimizer.kwargs.lr", values: [value(0.1), value(0.1), value(0.3)] },
    { component: "optimizer", path: ["kwargs", "warmup"], address: "optimizer: optimizer.kwargs.warmup",
      values: [value(5, "override"), value(5, "override"), value(0, null, { default: true })] },
    { component: null, path: ["rng_seed"], address: "session_config.rng_seed", values: [value(1), value(2), value(1)] },
  ],
  shared: [{ component: null, path: ["max_iterations"], address: "session_config.max_iterations", values: [value(10, "session"), value(10, "session"), value(10, "session")] }],
  within: [{ component: "scheduler", path: ["kwargs", "t_max"], address: "scheduler: scheduler.kwargs.t_max", values: [ABSENT, ABSENT, value(10, "session")] }],
  defaults_filled: true, problems: [],
};

const RECORDS: Records = {
  experiments: [A, B, C], attempts: [1, 2, 0], not_here: [], problems: [],
  facts: [
    { group: "code", name: "commit", values: ["c1", "c1", null], differs: false, unit: null },
    { group: "environment", name: "torch", values: ["2.13", "2.14", null], differs: true, unit: null },
    { group: "cost", name: "runs", values: [1, 2, null], differs: true, unit: "count" },
    { group: "cost", name: "GPU-hours", values: [1.5, 2.0, null], differs: true, unit: "hours" },
    { group: "cost", name: "ended", values: ["ok", "ok", null], differs: false, unit: null },
  ],
};

test("every lens has the same columns: the groups of the same configuration, an experiment each when none is known", () => {
  const columns = lensColumns([A, B, C], [[A, B], [C]]);
  expect(columns.map((column) => [column.name, column.places])).toEqual([["G1", [0, 1]], ["G2", [2]]]);
  expect(lensColumns([A, B], []).map((column) => column.experiments)).toEqual([[A], [B]]);
  expect(agreed(["a", "a"])).toEqual({ text: "a", varies: [] });
  expect(agreed(["a", "b", "a"])).toEqual({ text: "varies (2)", varies: ["a", "b"] });
});

test("a column says what its experiments' records agree on, a cost counted in numbers summed, none as a dash", () => {
  const [one, other] = lensColumns(RECORDS.experiments, [[A, B], [C]]);
  const fact = (name: string) => RECORDS.facts.find((each) => each.name === name)!;
  expect(recordText(fact("commit"), one!).text).toBe("c1");
  expect(recordText(fact("torch"), one!)).toEqual({ text: "varies (2)", varies: ["2.13", "2.14"] });
  expect(recordText(fact("runs"), one!).text).toBe("3");
  expect(recordText(fact("GPU-hours"), one!).text).toBe("3.5 h");
  expect(recordText(fact("commit"), other!).text).toBe("—");                    // no run of it recorded here
  expect(lensFacts(RECORDS, "cost").map((each) => each.name)).toEqual(["runs", "GPU-hours", "ended"]);
  expect(lensFacts(RECORDS, "code").map((each) => each.name)).toEqual(["commit", "torch"]);
  expect([hoursText(3.24), hoursText(0.25), hoursText(0.01)]).toEqual(["3.2 h", "15 min", "36 s"]);
  // A long value (a checkpoint's path) is written by its end, where paths differ; the whole is kept to be read.
  const path = "/scratch/batches/sweep-20261009T120000Z-1b97e03a03fc/tasks/probes/sweep/000/checkpoints/20261218_164806";
  expect(cellText(path)).toEqual({ shown: `…${path.slice(-43)}`, whole: path });
  expect(cellText("0.001")).toEqual({ shown: "0.001" });
});

test("a comparison names what it compares: each tag, each experiment picked, every launch none is picked of", () => {
  const search = comparisonSearch({ mission: ["a", "b"], experiment: "a/run/x/000", tag: ["keep", "keep"], lens: "config" });
  expect(search.tag).toEqual(["keep"]);
  expect(search.lens).toBe("config");
  expect(targetsOf(search)).toEqual(["tag:keep", "experiment:a/run/x/000", "launch:b"]);
  // With a tag the bridge works out the sessions; without, the query is as it was.
  expect(comparisonQuery(search)).toEqual({ target: targetsOf(search), run: [], metric: [], seed_groups: true });
  expect(comparisonQuery(comparisonSearch({ mission: "a" }))).toEqual({ mission: ["a"], run: [], metric: [], seed_groups: true });
  expect(hasSources(comparisonSearch({ tag: "keep" }))).toBe(true);
  // The lens looked at first is not written in the address; one that is none is dropped; tags are not picked beside runs.
  expect(comparisonSearch({ mission: "a", lens: "outcomes" })).not.toHaveProperty("lens");
  expect(comparisonSearch({ mission: "a", lens: "nothing" })).not.toHaveProperty("lens");
  expect(comparisonSearch({ run: "r", tag: "keep" })).not.toHaveProperty("tag");
});

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/meta") return json({ naavik_version: "0.9", api_version: 1, repository: "/work/repo" });
    if (url.pathname === "/api/v1/missions") return json({ items: [{ mission: "sweep-1" }, { mission: "sweep-2" }], next_cursor: null, unreachable_hosts: [], warnings: [] });
    if (url.pathname === "/api/v1/tags") return json({ items: [{ name: "keep", colour: "#a3e635", description: "", members: [], gone: [] }], steps: { undo: null, redo: null } });
    return answer(url, sent);
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, sent: bridge.sent };
}

const lenses = (url: URL) => (url.pathname === "/api/v1/comparisons/config" ? json(CONFIG)
  : url.pathname === "/api/v1/comparisons/records" ? json(RECORDS) : undefined);

test("the Config lens shows what differs under its component, a column per configuration, each value with where it comes from", async () => {
  const { sent } = renderAt("/comparisons?mission=sweep-1&mission=sweep-2&lens=config", lenses);
  const table = within(await screen.findByRole("table", { name: "What their configs differ in" }));
  expect(table.getByRole("columnheader", { name: "G1: 2 experiments" }).textContent).toMatch(/probes\/lr\/000.*probes\/lr\/001/);
  expect(table.getByRole("columnheader", { name: "G2: 1 experiment" })).toBeTruthy();

  const cells = (row: string) => within(table.getByRole("row", { name: row })).getAllByRole("cell").slice(1).map((cell) => cell.textContent);
  expect(cells("optimizer: optimizer.kwargs.lr")).toEqual(["0.1vary", "0.3vary"]);
  expect(cells("optimizer: optimizer.kwargs.warmup")).toEqual(["5override", "0default"]);          // a default filled in says so
  expect(cells("session_config.rng_seed")).toEqual(["varies (2)vary", "1vary"]);                  // the seeds of one configuration
  expect(cells("component scheduler")).toEqual(["—", "has it"]);                                  // a component not every one has
  expect(table.getByText("components not every one has")).toBeTruthy();

  // What comes with that component, and what all share, are folded below.
  expect(screen.getByRole("button", { name: "Comes with a component not every one has (1)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Shared by every one (1)" })).toBeTruthy();
  const asked = sent.find((request) => request.url.pathname === "/api/v1/comparisons/config")!;
  expect(asked.url.searchParams.getAll("target")).toEqual(["launch:sweep-1", "launch:sweep-2"]);
});

test("the lens looked at is kept in the address; code and cost read the runs' records under the Config lens's columns", async () => {
  const { router, sent } = renderAt("/comparisons?mission=sweep-1&mission=sweep-2&lens=code", lenses);
  const code = within(await screen.findByRole("table", { name: "Their code and environment" }));
  await waitFor(() => expect(code.getByRole("columnheader", { name: "G1: 2 experiments" })).toBeTruthy());
  const cells = (table: ReturnType<typeof within>, row: string) =>
    within(table.getByRole("row", { name: row })).getAllByRole("cell").slice(1).map((cell) => cell.textContent);
  expect(cells(code, "environment torch")).toEqual(["varies (2)", "—"]);
  expect(code.queryByRole("row", { name: "cost runs" })).toBeNull();
  expect(screen.getByText("1 of 3 experiments have no run recorded here: they say nothing.")).toBeTruthy();

  fireEvent.click(within(screen.getByRole("radiogroup", { name: "What is looked at" })).getByRole("radio", { name: "Cost" }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ lens: "cost" }));
  const cost = within(await screen.findByRole("table", { name: "What they cost" }));
  expect(cells(cost, "cost GPU-hours")).toEqual(["3.5 h", "—"]);
  expect(cells(cost, "cost runs")).toEqual(["3", "—"]);
  expect(sent.filter((request) => request.url.pathname === "/api/v1/comparisons/summary")).toHaveLength(0);   // outcomes not looked at
  // How outcomes are read (their metrics, seed groups) is asked only where they are looked at.
  expect(screen.queryByRole("switch", { name: "Seed groups" })).toBeNull();
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "What is looked at" })).getByRole("radio", { name: "Outcomes" }));
  expect(await screen.findByRole("switch", { name: "Seed groups" })).toBeTruthy();
});

test("a tag picked is compared by what it selects; a launch of it that is not here is offered to fetch", async () => {
  const summary = {
    metrics: [], last_n: null, fields: ["last"], columns: [], sessions: [], groups: null, seed_keys: [], shared: {},
    unknown_config_sessions: [], ignored_keys: [], sort: null, problems: [], sources: [], not_here: ["sweep-9"], tensorboard_command: null,
  };
  const { sent } = renderAt("/comparisons?tag=keep", (url) => (url.pathname === "/api/v1/comparisons/summary" ? json(summary) : undefined));
  expect(await screen.findByRole("button", { name: "Fetch sweep-9's metrics" })).toBeTruthy();
  const asked = sent.find((request) => request.url.pathname === "/api/v1/comparisons/summary")!;
  expect(asked.url.searchParams.getAll("target")).toEqual(["tag:keep"]);
  expect(asked.url.searchParams.getAll("mission")).toEqual([]);
  expect(screen.getByRole("radiogroup", { name: "What is looked at" })).toBeTruthy();
});

test("recorded runs alone have their outcomes to look at: no other lens is offered", async () => {
  renderAt("/comparisons?run=4f2a", () => undefined);
  await screen.findByRole("heading", { name: "Comparisons" });
  await waitFor(() => expect(screen.queryByRole("radiogroup", { name: "What is looked at" })).toBeNull());
});

test("the Overview lens shows what is picked as a mission's launches are overviewed, whatever files they are of", async () => {
  const base = overviewAnswer();
  const files = ["missions/first.yaml", "missions/second.yaml"];
  const overview = { ...base, file: null, targets: ["launch:sweep-1", "launch:sweep-2"],
    launches: base.launches.map((launch, at) => ({ ...launch, file: files[at % 2]! })) };
  const { sent } = renderAt("/comparisons?mission=sweep-1&mission=sweep-2&lens=overview",
    (url) => (url.pathname === "/api/v1/missions/overview" ? json(overview) : undefined));

  const shown = within(await screen.findByLabelText("Mission overview"));
  expect(await shown.findByRole("region", { name: "How the launches went" })).toBeTruthy();
  expect(shown.getByText("missions/first.yaml · missions/second.yaml")).toBeTruthy();       // the files its launches are of
  expect(shown.queryByRole("link", { name: /all launches/ })).toBeNull();                   // no one mission's list of launches
  expect(shown.getByRole("region", { name: "Configurations" })).toBeTruthy();
  // The selected configuration is launched again from the mission file its own launch is of.
  const selected = within(shown.getByRole("region", { name: "The selected configuration" }));
  const best = overview.configurations[overview.best!]!;
  const file = overview.launches.filter((launch) => best.launches.includes(launch.launch)).at(-1)!.file;
  expect(selected.getByRole("link", { name: "Launch again with…" }).getAttribute("href")).toContain(`/missions/${file}`);

  const asked = sent.find((request) => request.url.pathname === "/api/v1/missions/overview")!;
  expect(asked.url.searchParams.getAll("target")).toEqual(["launch:sweep-1", "launch:sweep-2"]);
  expect(asked.url.searchParams.get("file")).toBeNull();
});
