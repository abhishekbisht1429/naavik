import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { overviewAnswer } from "./overview/overviewTesting";
import { agreed, hoursText, lensColumns, lensFacts, type Records, recordText } from "./lenses";
import { cellText } from "./LensTable";
import { comparisonQuery, comparisonSearch, hasSources, targetsOf } from "./search";

afterEach(cleanup);

const [A, B, C] = ["experiment:sweep-1/probes/lr/000", "experiment:sweep-1/probes/lr/001", "experiment:sweep-2/probes/lr/000"];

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

test("the page is the overview alone: there is no lens to choose, whatever the address names; recorded runs alone have none", async () => {
  const overview = { ...overviewAnswer(), file: null, targets: ["launch:sweep-1", "launch:sweep-2"] };
  const { sent } = renderAt("/comparisons?mission=sweep-1&mission=sweep-2&lens=config",
    (url) => (url.pathname === "/api/v1/missions/overview" ? json(overview) : undefined));
  expect(await screen.findByLabelText("Mission overview")).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "What is looked at" })).toBeNull();
  // Nothing the lenses read is asked for.
  const asked = sent.map((request) => request.url.pathname);
  for (const route of ["/api/v1/comparisons/summary", "/api/v1/comparisons/config"]) expect(asked).not.toContain(route);
  cleanup();

  renderAt("/comparisons?run=4f2a", () => undefined);
  expect(await screen.findByText("Recorded runs alone have no overview: pick launches or tags to compare.")).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "What is looked at" })).toBeNull();
});

test("the Overview lens shows what is picked as a mission's launches are overviewed, whatever files they are of", async () => {
  const base = overviewAnswer();
  const files = ["missions/first.yaml", "missions/second.yaml"];
  const overview = { ...base, file: null, targets: ["launch:sweep-1", "launch:sweep-2"],
    launches: base.launches.map((launch, at) => ({ ...launch, file: files[at % 2]! })) };
  const { sent } = renderAt("/comparisons?mission=sweep-1&mission=sweep-2&lens=overview",
    (url) => (url.pathname === "/api/v1/missions/overview" ? json(overview) : undefined));

  const shown = within(await screen.findByLabelText("Mission overview"));
  expect(await shown.findByRole("region", { name: "Launch history" })).toBeTruthy();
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
