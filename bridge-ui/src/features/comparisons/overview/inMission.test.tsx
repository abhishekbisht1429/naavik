import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import type { Model } from "../../../api/models";
import { json, liveEventStream } from "../../../api/testing";
import { overviewLink } from "./overviewAddress";
import { launchOf, MISSION_PATH, renderOverviewAt } from "./overviewPageTesting";
import { analysedAnswer, FIRST, PROBE_1, PROBE_SESSION_FILE, PROBES_FILE, SECOND } from "./overviewTesting";

afterEach(cleanup);

const EXPERIMENT = "probes/lr/001";

function experimentState(name: string): Model<"ExperimentState"> {
  return {
    name, values: "", variant: null, settings: [], state: "done", detail: "", attempt: null, live: false, in_queue: false,
    waiting: null, config_file: null, blocked_by: null, log: null, waiting_for: null, location: null,
  };
}

/** What the bridge says of `launch` (a launch of `file`, analysing `sources`) and of its experiment. */
function launchAnswer(launch: string, file: string, sources: string[] = []) {
  return (url: URL) => {
    if (url.pathname === `/api/v1/missions/${launch}`) {
      return json({
        mission: { ...launchOf(launch, "2026-12-01T09:00:00Z"), launched_file: file, file_now: file, source_missions: sources },
        host: { transport: "ssh", name: "cluster" }, problem: null, warnings: [], experiments: [experimentState(EXPERIMENT)], steps: [],
      });
    }
    if (url.pathname === `/api/v1/missions/${launch}/events`) return liveEventStream().response;
    if (url.pathname === `/api/v1/missions/${launch}/experiments/${EXPERIMENT}`) {
      return json({
        warnings: [], host: { transport: "ssh", name: "cluster" }, experiment: experimentState(EXPERIMENT), record: null,
        config: {}, config_text: "", attempts: [], checkpoints: [], steps: [],
      });
    }
    if (url.pathname === "/api/v1/annotations") return json({ warnings: [], items: [] });
    return undefined;
  };
}

test("an experiment's page links to its mission's overview, opened on its configuration", async () => {
  renderOverviewAt(`/launches/${FIRST}/experiments/${EXPERIMENT}`, undefined, launchAnswer(FIRST, MISSION_PATH));

  fireEvent.click(await screen.findByRole("link", { name: /^The overview of mission / }));

  const selected = within(await screen.findByRole("region", { name: "The selected configuration" }));
  expect(selected.getByText("A1 · selected")).toBeTruthy();
});

test("an analysis launch links to each launch it analysed, and to the results of its analyses there", async () => {
  const { router } = renderOverviewAt(`/launches/${PROBE_1}`, undefined, launchAnswer(PROBE_1, PROBES_FILE, [FIRST]));

  const line = await screen.findByText("analyses the checkpoints of");
  const links = within(line.parentElement!);
  expect(links.getByRole("link", { name: FIRST }).getAttribute("href")).toBe(`/launches/${FIRST}`);
  // Its results there, whichever session files its analyses ran (a results page's file is one of those, not its mission file).
  const results = router.buildLocation({
    to: "/launches/$launch/analysis/results", params: { launch: FIRST }, search: { file: "", launches: [PROBE_1] },
  }).href;
  expect(links.getByRole("link", { name: `The results of these analyses of ${FIRST}` }).getAttribute("href")).toBe(results);
});

test("an analysis's results page links to the overview of the mission it analysed, scored by that analysis", async () => {
  const listing = { next_cursor: null, unreachable_hosts: [], warnings: [] };
  const answer = launchAnswer(FIRST, MISSION_PATH);
  // Its file is the session file its analyses ran; the overview names the analysis by their launches' mission file.
  const { router } = renderOverviewAt(`/launches/${FIRST}/analysis/results?file=${encodeURIComponent(PROBE_SESSION_FILE)}`, undefined,
    (url) => (url.pathname === "/api/v1/missions"
      ? json({ ...listing, items: url.searchParams.get("active") === "true" ? []
        : [{ ...launchOf(PROBE_1, "2026-12-10T09:00:00Z"), launched_file: PROBES_FILE, source_missions: [FIRST] }] })
      : answer(url)));

  const link = await screen.findByRole("link", { name: /^The overview of mission / });

  expect(link.getAttribute("href")).toBe(router.buildLocation(overviewLink(MISSION_PATH, { launch: FIRST, analysis: PROBES_FILE })).href);
});

test("a configuration's analyses link to their results pages, one per launch of it they read", async () => {
  const { router } = renderOverviewAt(`/missions/${MISSION_PATH}`, () => analysedAnswer());
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));

  const analyses = within(await screen.findByRole("generic", { name: "Analyses of its checkpoints" }));
  const results = analyses.getAllByRole("link", { name: /^The results of .* for launch #1$/ });

  const page = router.buildLocation({
    to: "/launches/$launch/analysis/results", params: { launch: FIRST }, search: { file: PROBE_SESSION_FILE, launches: [PROBE_1] },
  }).href;
  expect(results.map((each) => each.getAttribute("href"))).toContain(page);
});

test("the selected configuration's ways out are links: its analyses' missions, the checkpoints to analyse", async () => {
  const { router } = renderOverviewAt(`/missions/${MISSION_PATH}`, () => analysedAnswer());
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  const selected = within(await screen.findByRole("region", { name: "The selected configuration" }));

  const open = selected.getAllByRole("link", { name: "Open probes.yaml" })[0]!;
  expect(open.getAttribute("href")).toBe(router.buildLocation(overviewLink(PROBES_FILE)).href);

  fireEvent.click(selected.getByRole("button", { name: "Analyse checkpoints…" }));
  const items = await screen.findAllByRole("menuitem");
  expect(items.length).toBeGreaterThan(0);
  for (const item of items) expect(item.getAttribute("href")).toMatch(/^\/launches\/[^/?]+\?analyseExperiment=/);
});

test("launching a configuration again is a link to its mission's builder, with what it changed", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`, () => analysedAnswer());
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  const selected = within(await screen.findByRole("region", { name: "The selected configuration" }));

  const again = new URL(selected.getByRole("link", { name: "Launch again with…" }).getAttribute("href")!, "http://here");

  expect(again.pathname).toBe(`/missions/${MISSION_PATH}`);
  expect(again.searchParams.get("edit")).toBe("true");
  expect(JSON.parse(again.searchParams.get("again")!)).toMatchObject({ name: "again-a1" });
});

test("a launch said by its number is a link to its page, in the selected configuration and on the timeline", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`, () => analysedAnswer());
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  const selected = within(await screen.findByRole("region", { name: "The selected configuration" }));

  const number = selected.getAllByRole("link", { name: /^Launch #\d+'s page$/ })[0]!;
  const timeline = within(screen.getByRole("img", { name: "Mission history" }));
  const label = timeline.getByRole("link", { name: number.getAttribute("aria-label")! });

  expect(number.getAttribute("href")).toMatch(/^\/launches\/[^/?]+$/);
  expect(label.getAttribute("href")).toBe(number.getAttribute("href"));
});

test("the overview's history unfolds the mission's list of its launches, under its timeline", async () => {
  renderOverviewAt(`/missions/${MISSION_PATH}`, () => analysedAnswer());
  const went = within(await screen.findByRole("region", { name: "Mission history" }));

  fireEvent.click(went.getByRole("button", { name: /show the list/ }));

  expect(await went.findByRole("region", { name: "Launches" })).toBeTruthy();
  expect(went.getByRole("img", { name: "Mission history" })).toBeTruthy();
});

test("a mission's launches are numbered in the order they were launched, whatever their IDs", async () => {
  // The older launch's ID sorts after the newer's.
  const answer = JSON.parse(JSON.stringify(analysedAnswer()).replaceAll(FIRST, "zz-older").replaceAll(SECOND, "aa-newer"));
  renderOverviewAt(`/missions/${MISSION_PATH}`, () => answer);
  const timeline = within(await screen.findByRole("img", { name: "Mission history" }));

  const labels = timeline.getAllByRole("link", { name: /^Launch #\d+'s page$/ });

  expect(labels.map((label) => label.getAttribute("aria-label"))).toEqual(["Launch #1's page", "Launch #2's page"]);
  expect(labels[0]!.getAttribute("href")).toBe("/launches/zz-older");
});

test("a configuration run in many launches names the first few and counts the rest", async () => {
  const many = Array.from({ length: 20 }, (_, index) => `sweep-${String(index + 1).padStart(2, "0")}`);
  const answer = analysedAnswer();
  answer.launches = many.map((launch, index) => ({ ...answer.launches[0]!, launch, created: `2026-12-${String(index + 1).padStart(2, "0")}T09:00:00Z` }));
  answer.configurations = answer.configurations.map((configuration) => ({ ...configuration, launches: many }));
  renderOverviewAt(`/missions/${MISSION_PATH}`, () => answer);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  const selected = within(await screen.findByRole("region", { name: "The selected configuration" }));

  const ran = selected.getByText(/^ran in launches/);

  expect(within(ran).getAllByRole("link")).toHaveLength(8);
  expect(ran.textContent).toContain("+12 more");
});
