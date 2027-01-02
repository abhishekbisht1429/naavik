import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { bridgeClient } from "../../../api/client";
import { BridgeProvider } from "../../../api/hooks";
import type { Model } from "../../../api/models";
import { event, fakeBridge, json, liveEventStream, message } from "../../../api/testing";
import { routeTree } from "../../../app/router";
import { rememberedBefore } from "../../../ui/kept";
import { BEST_COLOUR, litColour } from "./overview";
import { analysedAnswer, analysisMissionAnswer, FIRST, overviewAnswer, PROBE_1, PROBE_2, PROBES_FILE, SECOND, VERDICT } from "./overviewTesting";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const PATH = "campaigns/vit/missions/sweep.yaml";
const MISSION = { name: "sweep", base: { config_file: "configs/train.yaml" }, jobs: { train: { recipes: [{ name: "lr" }] } } };
const FILE: Model<"MissionFileView"> = { path: PATH, sha256: "s", text: "name: sweep\n", mission: MISSION, version: "v2", generated_from: null,
  recipe_experiments: { train: [{ combinations: 1, combinations_run: 1, experiments: 1 }] } };

function launch(id: string, created: string): Model<"Mission"> {
  return {
    mission: id, created, host: { transport: "ssh", name: "cluster" }, launched_with_host: "cluster",
    batch_dir: `/scratch/${id}`, description: null, experiment_count: 4, status: "submitted", error: null,
    origin: "local", submitted_from: null, state: null, active: null, experiment_states: null, now: null,
    problem: null, observed_at: null, state_is_final: false, launch_notice: null, attempts: [], campaign: "vit", launched_file: PATH,
    file_now: PATH, mission_file_version: "v2", number: null, version_number: null, one_session_file: null, kind: null, session_values: null, source_missions: [], trained_from: [],
  };
}

function renderAt(path: string, overview: (url: URL) => Model<"MissionOverviewView"> = () => overviewAnswer(), tags?: Model<"TagView">[]) {
  const bridge = fakeBridge((url) => {
    if (tags && url.pathname === "/api/v1/tags") return json({ items: tags, steps: { undo: null, redo: null } });
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === `/api/v1/mission-files/${PATH}`) return json(FILE);
    if (url.pathname === "/api/v1/launch-states/events") return liveEventStream().response;
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/missions/overview") return json(overview(url));
    if (url.pathname === "/api/v1/missions/overview/verdict") return json(VERDICT);
    if (url.pathname === "/api/v1/missions") {
      return json({ items: [launch(SECOND, "2026-12-05T09:00:00Z"), launch(FIRST, "2026-12-01T09:00:00Z")], next_cursor: null, unreachable_hosts: [] });
    }
    return undefined;
  });
  // By a reader who chose the Graph view of this mission before (it opens as the tree): what these tests are of.
  rememberedBefore(`missionOverview:view:${path.match(/^\/missions\/([^?#]+)/)?.[1] ?? ""}`, "graph");
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Mantine as in tests: no transitions, a popover's dropdown shown however jsdom places its target.
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { ...bridge, router };
}

const overviewAsked = (asked: URL[]) => asked.filter((url) => url.pathname === "/api/v1/missions/overview");

test("a launched mission opens on how its launches went: in short, by launch, on its ring, its best selected", async () => {
  renderAt(`/missions/${PATH}`);

  // The overview is the mission's page, not a tab of it.
  const short = await screen.findByLabelText("The mission in short");
  expect(screen.queryByRole("tab", { name: "Overview" })).toBeNull();
  expect(short.textContent).toMatch(/2 launches/);
  expect(short.textContent).toMatch(/8 experiments/);
  expect(short.textContent).toMatch(/4 configurations/);

  const went = within(screen.getByRole("img", { name: "Mission history" }));
  expect(went.getByLabelText("Launch #1")).toBeTruthy();
  expect(went.getByLabelText("Launch #2")).toBeTruthy();

  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  for (const name of ["A0", "A1", "B0", "B1"]) expect(ring.getByRole("button", { name: new RegExp(`^${name} `) })).toBeTruthy();
  expect(ring.getByRole("button", { name: /^B1 / }).getAttribute("aria-pressed")).toBe("true");
  // The path to the best is drawn as such.
  expect(ring.getByLabelText("Link B0 – B1").getAttribute("data-path")).toBe("true");

  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(selected.getByText("B1 · selected")).toBeTruthy();
  expect(selected.getByLabelText("Its score").textContent).toBe("0.750");
  expect(selected.getByText("Differs from attn.yaml")).toBeTruthy();
  const changed = selected.getByLabelText("Its settings changed").textContent ?? "";
  expect(changed).toMatch(/lr/);
  expect(changed).toMatch(/1e-3 → 3e-4/);
  expect(selected.getByLabelText("Its runs").textContent).toMatch(/probes\/attn-lr\/000/);
});

test("a dot clicked is the one selected", async () => {
  renderAt(`/missions/${PATH}`);

  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));

  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(selected.getByText("A1 · selected")).toBeTruthy();
  expect(selected.getByLabelText("Its score").textContent).toBe("0.730");
  expect(selected.getByText("Differs from train.yaml")).toBeTruthy();
  expect(ring.getByRole("button", { name: /^A1 / }).getAttribute("aria-pressed")).toBe("true");
});

test("the outcome picked asks the overview again by it", async () => {
  const bridge = renderAt(`/missions/${PATH}`, (url) => {
    const reading = url.searchParams.get("reading") ?? "mean_last_n";
    const base = overviewAnswer();
    return { ...base, outcome: { ...base.outcome!, reading } };
  });

  fireEvent.click(await screen.findByRole("button", { name: "Outcome" }));
  fireEvent.click(await screen.findByRole("radio", { name: "best" }));

  await waitFor(() => expect(overviewAsked(bridge.asked).some((url) => url.searchParams.get("reading") === "best")).toBe(true));
  const asked = overviewAsked(bridge.asked).find((url) => url.searchParams.get("reading") === "best")!;
  expect(asked.searchParams.get("file")).toBe(PATH);
  expect(asked.searchParams.get("metric")).toBe("val/acc:max");
  await waitFor(() => expect(screen.getByRole("button", { name: "Outcome" }).textContent).toMatch(/val\/acc · best · higher is better/));
});

test("a mission whose launches are not here says so, and offers to fetch them", async () => {
  renderAt(`/missions/${PATH}`, () => {
    const base = overviewAnswer();
    return { ...base, launches: [base.launches[0]!, { ...base.launches[1]!, here: false }] };
  });

  expect(await screen.findByRole("button", { name: /Fetch/ })).toBeTruthy();
  expect(within(screen.getByRole("img", { name: "Mission history" })).getByLabelText("Launch #2").textContent).toMatch(/not fetched/);
});

test("the mission's summary and its launches are on its overview's page: the summary last, the launches under its history", async () => {
  renderAt(`/missions/${PATH}`);

  const history = await screen.findByRole("region", { name: "Mission history" });
  const summary = screen.getByRole("region", { name: "Mission summary" });
  expect(history.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(summary).getByRole("button", { name: "Preview launch" })).toBeTruthy();

  // Its launches' list is folded under the timeline until asked for.
  expect(screen.queryByRole("region", { name: "Launches" })).toBeNull();
  fireEvent.click(within(history).getByRole("button", { name: /show the list/ }));
  expect(await within(history).findByRole("region", { name: "Launches" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Mission summary" })).toBeTruthy();
});

test("the configurations as a tree: a leaf per configuration, a click selects it, a recipe added splits by it", async () => {
  renderAt(`/missions/${PATH}`);

  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  for (const name of ["A0", "A1", "B0", "B1"]) expect(tree.getByRole("button", { name: new RegExp(`^${name} `) })).toBeTruthy();
  expect(tree.getByRole("button", { name: /^B1 / }).getAttribute("aria-pressed")).toBe("true");
  expect(tree.getByRole("button", { name: /^Level session file/ })).toBeTruthy();

  fireEvent.click(tree.getByRole("button", { name: /^A0 / }));
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText("A0 · selected")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Add column" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Split by recipe too" }));
  expect(await tree.findByRole("button", { name: /^Level recipe/ })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Split by recipe too" })).toBeNull());
  fireEvent.click(tree.getByRole("button", { name: "Split no more by recipe" }));
  fireEvent.click(screen.getByRole("button", { name: "Add column" }));
  expect(await screen.findByRole("menuitem", { name: "Split by recipe too" })).toBeTruthy();
});

test("the bottom: what each setting does, or every experiment, a part of an axis kept by dragging along it", async () => {
  renderAt(`/missions/${PATH}`);

  const lr = within(await screen.findByRole("group", { name: "What lr does" }));
  expect(lr.getByLabelText("lr in its pairs").textContent).toBe("3e-4 better in 2 of 2 pairs");
  expect(within(screen.getByRole("group", { name: "What session file does" })).getByLabelText("session file in its pairs").textContent)
    .toBe("attn.yaml better in 2 of 2 pairs");
  fireEvent.click(lr.getByRole("button", { name: /^A0 / }));
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText("A0 · selected")).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "Every experiment" }));
  const figure = await screen.findByRole("img", { name: "Every experiment across the settings" });
  const all = within(figure);
  expect(all.getAllByLabelText(/ of [AB]\d$/)).toHaveLength(8);
  // Kept: the top of the outcome's axis (the plot spans 42 to 232 down the drawing).
  fireEvent.pointerDown(all.getByRole("slider", { name: "Keep a part of val/acc" }), { button: 0, clientY: 34, pointerId: 1 });
  fireEvent.pointerMove(figure, { clientY: 60, pointerId: 1 });
  fireEvent.pointerUp(figure, { clientY: 60, pointerId: 1 });
  await waitFor(() => expect(all.getAllByLabelText(/ of [AB]\d kept$/)).toHaveLength(2));
  expect(all.getAllByLabelText(/ of [AB]\d kept$/).every((line) => /of B1 kept$/.test(line.getAttribute("aria-label")!))).toBe(true);
  expect(all.getAllByLabelText(/ left out$/)).toHaveLength(6);
  expect(all.getByLabelText("val/acc kept")).toBeTruthy();
});

test("every experiment's axes grow upwards and move among each other; the outcome, last, says which way is better", async () => {
  renderAt(`/missions/${PATH}`);
  fireEvent.click(await screen.findByRole("radio", { name: "Every experiment" }));
  const all = within(await screen.findByRole("img", { name: "Every experiment across the settings" }));
  const order = () => all.getAllByRole("button", { name: /: drag it sideways/ }).map((axis) => axis.getAttribute("aria-label")!.split(":")[0]);
  expect(order()).toEqual(["Axis launch", "Axis session file", "Axis lr"]);
  expect(all.getByLabelText("Outcome val/acc, higher is better")).toBeTruthy();

  fireEvent.keyDown(all.getByRole("button", { name: /^Axis lr:/ }), { key: "ArrowLeft", altKey: true });

  await waitFor(() => expect(order()).toEqual(["Axis launch", "Axis lr", "Axis session file"]));
  const labels = all.getAllByLabelText(/^(Axis|Outcome) /).map((axis) => axis.getAttribute("aria-label")!);
  expect(labels[labels.length - 1]).toMatch(/^Outcome val\/acc/);
});

test("every experiment shows the step its outcome was read at, just before the outcome, and it moves as the others do", async () => {
  const base = overviewAnswer();
  renderAt(`/missions/${PATH}`, () => ({ ...base,
    experiments: base.experiments.map((experiment) => ({ ...experiment, value_step: experiment.launch === FIRST ? 1000 : 2000 })) }));
  fireEvent.click(await screen.findByRole("radio", { name: "Every experiment" }));
  const all = within(await screen.findByRole("img", { name: "Every experiment across the settings" }));
  const order = () => all.getAllByRole("button", { name: /: drag it sideways/ }).map((axis) => axis.getAttribute("aria-label")!.split(":")[0]);
  expect(order()).toEqual(["Axis launch", "Axis session file", "Axis lr", "Axis step read"]);
  expect(all.getByLabelText("Axis step read").textContent).toMatch(/1000.*1500.*2000/);
  expect(all.getAllByLabelText(/ of A0$/)[0]!.textContent).toMatch(/step read 1000$/);

  fireEvent.keyDown(all.getByRole("button", { name: /^Axis step read:/ }), { key: "ArrowLeft", altKey: true });

  await waitFor(() => expect(order()).toEqual(["Axis launch", "Axis session file", "Axis step read", "Axis lr"]));
  const labels = all.getAllByLabelText(/^(Axis|Outcome) /).map((axis) => axis.getAttribute("aria-label")!);
  expect(labels[labels.length - 1]).toMatch(/^Outcome val\/acc/);
});

test("a state hidden leaves the configurations none of whose runs is shown faint where they are, and not to be clicked", async () => {
  const base = overviewAnswer();
  renderAt(`/missions/${PATH}`, () => overviewAnswer({
    experiments: base.experiments.map((experiment) => (experiment.configuration === 3 ? { ...experiment, state: "failed", status: "failed" } : experiment)),
  }));
  const states = within(await screen.findByRole("group", { name: "Show configurations by their runs' states" }));
  expect(screen.queryAllByRole("button", { name: /\(hidden\)$/ })).toHaveLength(0);

  fireEvent.click(states.getByRole("button", { name: "failed" }));

  const hidden = await screen.findAllByRole("button", { name: /\(hidden\)$/ });
  expect(hidden).toHaveLength(1);
  expect(hidden[0]!.getAttribute("aria-label")).toMatch(/^B1 /);
  expect(states.getByRole("button", { name: "failed" }).getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(states.getByRole("button", { name: "failed" }));
  await waitFor(() => expect(screen.queryAllByRole("button", { name: /\(hidden\)$/ })).toHaveLength(0));
});

test("a state hidden hides its runs: a dot with done and failed runs is ringed and said by its done ones alone, on the ring and the tree", async () => {
  const base = overviewAnswer();
  renderAt(`/missions/${PATH}`, () => overviewAnswer({
    experiments: base.experiments.map((experiment) => (experiment.name === "probes/attn-lr/001" ? { ...experiment, state: "failed", status: "failed" }
      : experiment.name === "probes/lr/001" ? { ...experiment, state: "running", status: "running" } : experiment)),
  }));
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  const dot = (name: RegExp) => ring.getByRole("button", { name });
  const states = within(screen.getByRole("group", { name: "Show configurations by their runs' states" }));
  const said = async (name: RegExp) => {
    fireEvent.mouseMove(dot(name));
    await waitFor(() => expect(screen.getByRole("tooltip").textContent).toMatch(name));
    return [...screen.getByRole("tooltip").children].map((line) => line.textContent!);
  };

  // Everything shown: both of B1's runs round it, and said.
  expect(within(dot(/^B1 /)).getByLabelText("Its runs: 1 failed, 1 finished")).toBeTruthy();
  expect(await said(/^B1 /)).toContain("its runs: 1 failed, 1 done");

  // Failed hidden: B1 stays (a run of it is shown), ringed all round by its done run, and says that one is hidden.
  fireEvent.click(states.getByRole("button", { name: "failed" }));
  await waitFor(() => expect(within(dot(/^B1 /)).getByLabelText("Its runs: 1 finished (1 hidden)")).toBeTruthy());
  expect(within(dot(/^B1 /)).queryByLabelText(/failed/)).toBeNull();
  expect(dot(/^B1 /).getAttribute("aria-label")).not.toMatch(/\(hidden\)$/);
  expect(await said(/^B1 /)).toContain("its runs: 1 done · 1 hidden (1 failed)");

  // Running hidden too: A1's wave and its running run's arc are not drawn.
  expect(within(dot(/^A1 /)).getByLabelText("Running")).toBeTruthy();
  fireEvent.click(states.getByRole("button", { name: "running" }));
  await waitFor(() => expect(within(dot(/^A1 /)).queryByLabelText("Running")).toBeNull());
  expect(within(dot(/^A1 /)).getByLabelText("Its runs: 1 finished (1 hidden)")).toBeTruthy();

  // The tree draws the same runs.
  fireEvent.click(screen.getByText("Tree"));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  const leaf = (name: RegExp) => within(tree.getByRole("button", { name }));
  expect(leaf(/^B1 /).getByLabelText("Its runs: 1 finished (1 hidden)")).toBeTruthy();
  expect(leaf(/^B1 /).getByText(/its runs: 1 hidden \(1 failed\)/)).toBeTruthy();
  expect(tree.queryAllByLabelText("Running")).toHaveLength(0);

  // Shown again: both.
  fireEvent.click(states.getByRole("button", { name: "failed" }));
  fireEvent.click(states.getByRole("button", { name: "running" }));
  await waitFor(() => expect(leaf(/^B1 /).getByLabelText("Its runs: 1 failed, 1 finished")).toBeTruthy());
  expect(tree.getAllByLabelText("Running")).toHaveLength(1);
});

test("how the overview is looked at is remembered: a state hidden, the tree, the launches listed are so when the page is opened again", async () => {
  const base = overviewAnswer();
  const failing = () => overviewAnswer({
    experiments: base.experiments.map((experiment) => (experiment.configuration === 3 ? { ...experiment, state: "failed", status: "failed" } : experiment)),
  });
  renderAt(`/missions/${PATH}`, failing);
  const states = within(await screen.findByRole("group", { name: "Show configurations by their runs' states" }));
  fireEvent.click(states.getByRole("button", { name: "failed" }));
  fireEvent.click(screen.getByText("Tree"));
  await screen.findByRole("img", { name: "Configurations as a tree" });
  fireEvent.click(screen.getByRole("button", { name: /show the list/ }));
  await screen.findByRole("region", { name: "Launches" });

  // The page closed and opened again (a reload: nothing of it left in memory).
  cleanup();
  renderAt(`/missions/${PATH}`, failing);

  await screen.findByRole("img", { name: "Configurations as a tree" });
  const again = within(screen.getByRole("group", { name: "Show configurations by their runs' states" }));
  expect(again.getByRole("button", { name: "failed" }).getAttribute("aria-pressed")).toBe("false");
  expect(await screen.findByRole("region", { name: "Launches" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /hide the list/ })).toBeTruthy();
});

test("the launches a tag limits the overview to are still so, counted and named, when the page is opened again", async () => {
  const base = overviewAnswer();
  const answer = (url: URL) => {
    const asked = url.searchParams.getAll("launch");
    return asked.length ? overviewAnswer({ launches: base.launches.filter((launch) => asked.includes(launch.launch)) }) : base;
  };
  const tags = [{ name: "keep", colour: "#a3e635", description: "", members: [`launch:${FIRST}`], gone: [] }];
  renderAt(`/missions/${PATH}`, answer, tags);
  const picker = await screen.findByRole("button", { name: "Launches shown" });
  await waitFor(() => expect(picker.textContent).toContain("all 2"));
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("checkbox", { name: /keep/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Launches shown" }).textContent).toContain("1 of 2"));

  // The page closed and opened again (a reload: nothing of it left in memory).
  cleanup();
  renderAt(`/missions/${PATH}`, answer, tags);

  const again = await screen.findByRole("button", { name: "Launches shown" });
  expect(again.textContent).toContain("1 of 2");
  expect(again.textContent).toContain("keep");
  fireEvent.click(again);
  expect((await screen.findByRole("checkbox", { name: /keep/ }) as HTMLInputElement).checked).toBe(true);
});

test("in the tree a larger score sits further along its track, whichever way is better, the tracks saying which", async () => {
  const base = overviewAnswer();
  renderAt(`/missions/${PATH}`, () => overviewAnswer({ outcome: { ...base.outcome!, higher_is_better: false } }));
  fireEvent.click(await screen.findByRole("radio", { name: "Tree" }));

  expect(await screen.findByLabelText(/^Scores: val\/acc, .* lower is better$/)).toBeTruthy();
  // Where its bar ends.
  const at = (name: string) => ["x", "width"].reduce((sum, side) => sum + Number(screen.getByLabelText(`${name} on the scores' track`).getAttribute(side)), 0);
  const scores = base.configurations.map((configuration) => configuration.score!.mean);
  const [lowest, highest] = [scores.indexOf(Math.min(...scores)), scores.indexOf(Math.max(...scores))];
  const names = ["A0", "A1", "B0", "B1"];
  expect(at(names[highest]!)).toBeGreaterThan(at(names[lowest]!));
});

const PROBES = "campaigns/vit/missions/probes.yaml";

/** The analysed overview scored as `url` asks: by the probe at depth 1 (A0 not analysed) when it names the analysis. */
function analysedAsked(url: URL): Model<"MissionOverviewView"> {
  const base = analysedAnswer();
  if (url.searchParams.get("analysis") !== PROBES) return base;
  const depth = JSON.parse(url.searchParams.get("own") ?? "{}")["probe.depth"];
  const entry = depth === 2 ? 1 : 0;
  const score = (mean: number | null) => (mean === null ? null : { mean, std: null, n: 2 });
  const means = entry === 0 ? [null, 0.66, 0.6, 0.62] : [null, null, null, 0.45];
  return {
    ...base,
    configurations: base.configurations.map((configuration, index) => ({ ...configuration, score: score(means[index]!) })),
    best: entry === 0 ? 1 : 3, path: [], path_links: [],
    analysis: { entry, file: PROBES, quantity: "probe/acc", settings: { "probe.depth": depth }, part: null,
      field: url.searchParams.get("field"), checkpoint: url.searchParams.get("checkpoint") ?? "latest", higher_is_better: true },
  };
}

test("the outcome may be one from the analyses of its launches: an entry per analysis configuration", async () => {
  const bridge = renderAt(`/missions/${PATH}`, analysedAsked);

  expect((await screen.findByLabelText("The mission in short")).textContent).toMatch(/analysed by probes\.yaml \(2 launches\)/);
  fireEvent.click(screen.getByRole("button", { name: "Outcome" }));
  const analyses = within(await screen.findByRole("group", { name: "From analyses of its launches: probes.yaml" }));
  expect(analyses.getByText(/probes\.yaml \(#1 reads #1 · #2 reads #2\)/)).toBeTruthy();
  expect((await analyses.findByRole("button", { name: "probe/acc · probes.yaml · depth 1" })).textContent).toMatch(/3 configurations/);
  fireEvent.click(analyses.getByRole("button", { name: "probe/acc · probes.yaml · depth 2" }));

  await waitFor(() => expect(overviewAsked(bridge.asked).some((url) => url.searchParams.get("analysis") === PROBES)).toBe(true));
  const asked = overviewAsked(bridge.asked).find((url) => url.searchParams.get("analysis") === PROBES)!;
  expect(asked.searchParams.get("quantity")).toBe("probe/acc:max");
  expect(JSON.parse(asked.searchParams.get("own")!)).toEqual({ "probe.depth": 2 });
  expect(asked.searchParams.get("checkpoint")).toBe("latest");
  await waitFor(() => expect(screen.getByRole("button", { name: "Outcome" }).textContent)
    .toMatch(/probe\/acc · probes\.yaml · depth 2 · mean · latest checkpoint · higher is better/));

  // Read at each configuration's best checkpoint instead.
  fireEvent.click(await screen.findByRole("radio", { name: "best" }));
  await waitFor(() => expect(overviewAsked(bridge.asked).some((url) => url.searchParams.get("checkpoint") === "best")).toBe(true));
  // Back to its runs' own.
  fireEvent.click(within(screen.getByRole("group", { name: "From its own sessions" })).getByRole("button", { name: /val\/acc/ }));
  await waitFor(() => expect(overviewAsked(bridge.asked).at(-1)!.searchParams.get("analysis")).toBeNull());
});

test("scored by an analysis: a configuration not analysed is said so; the selected one lists its analyses and opens them", async () => {
  const { router } = renderAt(`/missions/${PATH}`, (url) => analysedAsked(url.searchParams.get("metric") ? url : new URL(
    `${url.origin}${url.pathname}?analysis=${PROBES}&own=${encodeURIComponent("{\"probe.depth\":1}")}`)));

  const ring = within(await screen.findByRole("img", { name: /mission ring/i }));
  expect(await ring.findByRole("button", { name: "A0 not analysed" })).toBeTruthy();
  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(selected.getByText("A1 · selected")).toBeTruthy();                                          // the best by the probe
  expect(selected.getByLabelText("Its score").textContent).toBe("0.660");
  const analyses = within(selected.getByLabelText("Analyses of its checkpoints"));
  expect(analyses.getByLabelText("probes.yaml · depth 1 probe/acc").textContent).toMatch(/#1 reads #1 · 10k–20k/);
  expect(selected.getByLabelText("probe/acc at its checkpoints")).toBeTruthy();

  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText("not analysed by this entry")).toBeTruthy();

  fireEvent.click(ring.getByRole("button", { name: /^B1 / }));
  const b1 = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(b1.getAllByRole("link", { name: "Open probes.yaml" })).toHaveLength(2);           // depth 1 and depth 2
  fireEvent.click(b1.getAllByRole("link", { name: "Open probes.yaml" })[0]!);
  await waitFor(() => expect(router.state.location.pathname).toBe(`/missions/${PROBES}`));
});

/** The overview scored by the probe at depth 1, as the address asks it. */
const byProbe = (url: URL) => analysedAsked(url.searchParams.get("metric") ? url : new URL(
  `${url.origin}${url.pathname}?analysis=${PROBES}&own=${encodeURIComponent("{\"probe.depth\":1}")}`));

test("scored by an analysis, the selected configuration's chart is of that quantity at its checkpoints, and its own sessions' metric is not drawn", async () => {
  renderAt(`/missions/${PATH}`, byProbe);
  await screen.findByRole("img", { name: /mission ring/i });
  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(selected.getByText("A1 · selected")).toBeTruthy();

  // What scores the page: the probe's accuracy at A1's two checkpoints analysed.
  expect(selected.getByRole("figure", { name: "probe/acc along training" })).toBeTruthy();
  expect(selected.getByLabelText("probe/acc at its checkpoints").textContent).toMatch(/^probe\/acc at its checkpoints \(probes\.yaml\)/);
  expect(selected.queryByLabelText("val/acc over training")).toBeNull();
});

test("scored by its runs' own metric, the selected configuration's first chart is of that metric, the analyses' values after it", async () => {
  renderAt(`/missions/${PATH}`, analysedAsked);
  const ring = within(await screen.findByRole("img", { name: /mission ring/i }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));

  const own = selected.getByLabelText("val/acc over training");
  expect(own.textContent).toMatch(/^val\/acc along training \(its own sessions\)/);
  expect(own.compareDocumentPosition(selected.getByRole("figure", { name: "probe/acc along training" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("scored by an analysis with one checkpoint analysed, or none: the selected panel and a pair compared say so in words, and no other metric passes for it", async () => {
  // Each configuration analysed at its 20k checkpoint only.
  const once = (url: URL) => {
    const answer = byProbe(url);
    return { ...answer, analysed: answer.analysed.map((item) => ({ ...item, points: item.points.slice(-1) })) };
  };
  renderAt(`/missions/${PATH}`, once);
  const ring = within(await screen.findByRole("img", { name: /mission ring/i }));
  const selected = () => within(screen.getByRole("region", { name: "The selected configuration" }));

  // A1, analysed once: its value there, in words; no curve of the probe, and its own metric is not the outcome's.
  expect(selected().getByText("A1 · selected")).toBeTruthy();
  expect(selected().getByRole("note", { name: "probe/acc at its checkpoints" }).textContent)
    .toBe("probe/acc at the one checkpoint analysed (20k): 0.660 · one checkpoint is no curve.");
  expect(selected().queryByRole("figure", { name: "probe/acc along training" })).toBeNull();
  expect(selected().queryByLabelText("val/acc over training")).toBeNull();

  // Compared with B0 in place: both said at that checkpoint.
  fireEvent.click(selected().getByRole("button", { name: "Compare with…" }));
  fireEvent.click(ring.getByRole("button", { name: /^B0 / }));
  const pair = within(await screen.findByRole("region", { name: "A1 compared with B0" }));
  expect(pair.getByRole("note", { name: "probe/acc of A1 and B0 along training" }).textContent)
    .toBe("probe/acc at the one checkpoint analysed (20k): A1 0.660, B0 0.600 · one checkpoint is no curve.");
  expect(pair.queryByLabelText("val/acc over training")).toBeNull();
  fireEvent.click(pair.getByRole("button", { name: "Close the comparison" }));

  // A0, never analysed: said, with no curve of something else in the outcome's place.
  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
  expect(selected().getByRole("note", { name: "probe/acc at its checkpoints" }).textContent)
    .toBe("No probe/acc to draw: not analysed, or its analyses are not fetched here.");
});

test("training vs analysis: a dot per configuration analysed, the best by the analysis ranked by its runs", async () => {
  renderAt(`/missions/${PATH}`, analysedAsked);

  fireEvent.click(await screen.findByRole("radio", { name: "Training vs analysis" }));
  const pairs = within(await screen.findByRole("group", { name: "Training vs analysis" }));
  expect(pairs.getAllByRole("button")).toHaveLength(3);                                           // A0 not analysed
  expect(pairs.getByLabelText("Best by the analysis").textContent).toBe("A1: best by probe/acc, 2nd by val/acc");
  fireEvent.click(pairs.getByRole("button", { name: /^B0: / }));
  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText("B0 · selected")).toBeTruthy();
});

// -- an analysis mission's own page --------------------------------------------------------------------

const PROBE_MISSION = { name: "probes", base: { config_file: "configs/probe.yaml" }, jobs: { eval: { recipes: [{ name: "probe" }] } } };

/** The analysis mission `probes.yaml`'s page: its overview as `overview` answers, what it recorded as `recorded`. */
function renderProbes(overview: (url: URL) => Model<"MissionOverviewView"> = () => analysisMissionAnswer(),
  recorded: (url: URL) => Model<"RecordedView"> = () => ({ warnings: [], quantities: [] })) {
  const file: Model<"MissionFileView"> = { path: PROBES_FILE, sha256: "p", text: "name: probes\n", mission: PROBE_MISSION, version: "v1", generated_from: null,
    recipe_experiments: { eval: [{ combinations: 1, combinations_run: 1, experiments: 1 }] } };
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === `/api/v1/mission-files/${PROBES_FILE}`) return json(file);
    if (url.pathname === "/api/v1/launch-states/events") return liveEventStream().response;
    if (url.pathname === "/api/v1/campaigns") return json([]);
    if (url.pathname === "/api/v1/hosts") return json({ warnings: [], items: [] });
    if (url.pathname === "/api/v1/missions/overview/recorded") return json(recorded(url));
    if (url.pathname === "/api/v1/missions/overview") return json(overview(url));
    if (url.pathname === "/api/v1/missions/overview/verdict") return json(VERDICT);
    if (url.pathname === "/api/v1/missions") {
      return json({ items: [PROBE_2, PROBE_1].map((id) => ({ ...launch(id, "2026-12-10T09:00:00Z"), launched_file: PROBES_FILE, file_now: PROBES_FILE,
        source_missions: [FIRST] })), next_cursor: null, unreachable_hosts: [] });
    }
    return undefined;
  });
  // By a reader who chose the Graph view of this mission before (it opens as the tree): what these tests are of.
  rememberedBefore(`missionOverview:view:${PROBES_FILE}`, "graph");
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/missions/${PROBES_FILE}`] }) });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { ...bridge, router };
}

test("an analysis mission's page: its configurations on the training it read, what each launch read, the best selected", async () => {
  const { router } = renderProbes();

  expect((await screen.findByLabelText("The mission in short")).textContent)
    .toMatch(/analysis mission · 2 launches \(#1 reads sweep\.yaml #1, #2 reads sweep\.yaml #2\) · 16 experiments \(16 done\) · 4 analysis configurations · .* · 4 of sweep\.yaml's 6 configurations read/);
  const ring = within(await screen.findByRole("img", { name: /mission ring/i }));
  for (const name of ["A0", "A1", "A2", "A3"]) expect(ring.getByRole("button", { name: new RegExp(`^${name} `) })).toBeTruthy();
  expect(ring.getByText("train.yaml × probe.yaml")).toBeTruthy();
  expect(screen.getByText(/^Analysis configurations · mission ring/)).toBeTruthy();

  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(selected.getByText("A3 · selected")).toBeTruthy();
  expect(selected.getByLabelText("Its score").textContent).toBe("0.700");
  const changed = selected.getByLabelText("Its settings changed").textContent!;
  expect(changed).toMatch(/source lr1e-3 → 3e-4/);
  expect(changed).toMatch(/depth \(its own\)6 → 12/);
  const experiments = selected.getByLabelText("Its experiments").textContent!;
  expect(experiments).toMatch(/probes #2 ↗eval\/probe\/012–015 ← sweep\.yaml #2/);
  expect(experiments).toMatch(/probes\/lr\/000, 001 · 10k–20k/);
  expect(selected.getByRole("figure", { name: "probe/acc of A3 along training" })).toBeTruthy();

  fireEvent.click(selected.getByRole("link", { name: "Open in sweep.yaml" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/missions/${PATH}`));
});

test("an analysis mission is scored by what its analyses recorded, at each configuration's latest checkpoint or its best", async () => {
  const bridge = renderProbes((url) => {
    const [quantity, way] = (url.searchParams.get("quantity") ?? "probe/acc:max").split(":");
    const base = analysisMissionAnswer();
    return { ...base, outcome: { ...base.outcome!, tag: quantity!, higher_is_better: way !== "min",
      reading: url.searchParams.get("checkpoint") === "best" ? "best" : "last" } };
  });

  fireEvent.click(await screen.findByRole("button", { name: "Outcome" }));
  const recorded = within(await screen.findByRole("group", { name: "What its analyses recorded" }));
  expect((await recorded.findByRole("button", { name: "probe/acc" })).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(recorded.getByRole("button", { name: "probe/loss" }));
  await waitFor(() => expect(overviewAsked(bridge.asked).some((url) => url.searchParams.get("quantity") === "probe/loss:min")).toBe(true));
  expect(overviewAsked(bridge.asked).at(-1)!.searchParams.get("checkpoint")).toBe("latest");
  await waitFor(() => expect(screen.getByRole("button", { name: "Outcome" }).textContent)
    .toMatch(/probe\/loss · mean · lower is better · at the latest checkpoint/));

  fireEvent.click(await screen.findByRole("radio", { name: "best" }));
  await waitFor(() => expect(overviewAsked(bridge.asked).at(-1)!.searchParams.get("checkpoint")).toBe("best"));
});

test("what an analysis mission's analyses recorded, of the configuration selected: every quantity along training", async () => {
  const bridge = renderProbes(undefined, () => ({ warnings: [], quantities: [
    { name: "probe/acc", kind: "scalar", role: "sample", fields: ["mean", "min", "max"], entries: 0, field: "mean",
      points: [[10000, 0.65], [20000, 0.7]], grid: [], iterations: [10000, 20000], problem: null },
    { name: "feature_norm", kind: "tensor", role: "sample", fields: ["mean"], entries: 12, field: "mean",
      points: [[10000, 2], [20000, 3]], grid: [["layer 0", [1, 2]], ["layer 11", [3, 4]]], iterations: [10000, 20000], problem: null },
  ] }));

  const recorded = within(await screen.findByRole("group", { name: "What A3's analyses recorded" }));
  const asked = bridge.asked.find((url) => url.pathname === "/api/v1/missions/overview/recorded")!;
  expect(asked.searchParams.get("file")).toBe(PROBES_FILE);
  expect(asked.searchParams.getAll("experiment")).toEqual(analysisMissionAnswer().configurations[3]!.experiments);
  const acc = within(recorded.getByLabelText("probe/acc recorded"));
  expect(acc.getByText("outcome")).toBeTruthy();
  expect(acc.getByLabelText("probe/acc at the latest checkpoint").textContent).toBe("0.700");
  expect(recorded.getByRole("img", { name: "feature_norm: 2 entries at 2 checkpoints" })).toBeTruthy();
  expect(within(recorded.getByLabelText("feature_norm recorded")).getByText(/12 entries → one, or their mean/)).toBeTruthy();
});

// -- kept, linked, said in full ----------------------------------------------------------------------

test("the launches' line under the timeline says how many there are and how the newest stands", async () => {
  renderAt(`/missions/${PATH}`);

  const history = within(await screen.findByRole("region", { name: "Mission history" }));
  const line = history.getByRole("button", { name: /show the list/ });
  expect(line.textContent).toMatch(/2 launches · newest #2: 4 done · launched /);
  expect(line.getAttribute("aria-expanded")).toBe("false");
});

test("a launch hovered in the list lights its configurations, as its column of the timeline does", async () => {
  renderAt(`/missions/${PATH}`);
  const history = within(await screen.findByRole("region", { name: "Mission history" }));
  fireEvent.click(history.getByRole("button", { name: /show the list/ }));
  const row = (await history.findByRole("link", { name: FIRST })).closest("tr")!;
  const configurations = screen.getByRole("region", { name: "Configurations" });
  expect(configurations.textContent).not.toMatch(/launch #1 lit/);

  fireEvent.mouseEnter(row);
  await waitFor(() => expect(configurations.textContent).toMatch(/launch #1 lit/));
  fireEvent.mouseLeave(row);
  await waitFor(() => expect(configurations.textContent).not.toMatch(/launch #1 lit/));
});

test("the outcome asked is kept while the mission's launches are looked at", async () => {
  const bridge = renderAt(`/missions/${PATH}`);

  fireEvent.click(await screen.findByRole("button", { name: "Outcome" }));
  fireEvent.click(await screen.findByRole("button", { name: "train/loss" }));
  await waitFor(() => expect(overviewAsked(bridge.asked).at(-1)!.searchParams.get("metric")).toBe("train/loss:min"));
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

  fireEvent.click(screen.getByRole("button", { name: /show the list/ }));
  expect(await screen.findByRole("region", { name: "Launches" })).toBeTruthy();
  const before = overviewAsked(bridge.asked).length;
  fireEvent.click(screen.getByRole("button", { name: /hide the list/ }));

  expect(await screen.findByLabelText("The mission in short")).toBeTruthy();
  await waitFor(() => expect(overviewAsked(bridge.asked).length).toBeGreaterThanOrEqual(before));
  expect(overviewAsked(bridge.asked).at(-1)!.searchParams.get("metric")).toBe("train/loss:min");
});

test("each run of the selected configuration opens its experiment's page", async () => {
  renderAt(`/missions/${PATH}`);

  const runs = within(await screen.findByLabelText("Its runs"));
  const link = runs.getByRole("link", { name: "Open #2 probes/attn-lr/000" });
  expect(link.getAttribute("href")).toBe(`/launches/${SECOND}/experiments/probes/attn-lr/000`);
});

test("many metrics are grouped by what they begin with, each named whole, and searched", async () => {
  const tags = ["val/acc", ...Array.from({ length: 10 }, (_, at) => `optimizer/param_group_${at}/lr`)];
  renderAt(`/missions/${PATH}`, () => overviewAnswer({ tags }));

  fireEvent.click(await screen.findByRole("button", { name: "Outcome" }));
  const group = await screen.findByRole("group", { name: "optimizer/" });
  expect(within(group).getByRole("button", { name: "optimizer/param_group_7/lr" }).textContent).toBe("param_group_7/lr");
  fireEvent.change(screen.getByRole("textbox", { name: "Search its own sessions' metrics" }), { target: { value: "group_3" } });
  expect(within(screen.getByRole("group", { name: "From its own sessions" })).getAllByRole("button").map((button) => button.getAttribute("aria-label")))
    .toEqual(["optimizer/param_group_3/lr"]);
});

// -- the ring and the tree, looked into ---------------------------------------------------------

test("a link's change is named where it is looked at: the hovered dot's links, none at rest", async () => {
  renderAt(`/missions/${PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  const labels = () => ring.queryAllByLabelText(/^Label /).length;

  // At rest none is named: not the path to the best's, nor the selected dot's (B1). A0 hovered: its two links'.
  expect(labels()).toBe(0);
  fireEvent.mouseEnter(ring.getByRole("button", { name: /^A0 / }));
  expect(labels()).toBe(2);
  fireEvent.mouseLeave(ring.getByRole("button", { name: /^A0 / }));
  expect(labels()).toBe(0);
});

test("a link's tip names its change, the way the link goes, over its verdict", async () => {
  renderAt(`/missions/${PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));

  fireEvent.mouseMove(ring.getByLabelText("Link A0 – A1"));

  const lines = [...(await screen.findByRole("tooltip")).children].map((line) => line.textContent);
  expect(lines[0]).toBe("A0 – A1");
  expect(lines[1]).toBe("A0 → A1: lr → 3e-4");
  expect(lines[2]).toMatch(/^A1 better by 0\.030/);
  // The session file's link: its change, then its verdict and what else may explain it.
  fireEvent.mouseMove(ring.getByLabelText("Link A1 – B1"));
  await waitFor(() => expect(screen.getByRole("tooltip").textContent).toMatch(/^A1 – B1/));
  expect([...screen.getByRole("tooltip").children].map((line) => line.textContent)).toEqual([
    "A1 – B1", "A1 → B1: frozen → [\"head.*\"]", "B1 better by 0.020 ±0.002, past the 0.005 its noise allows",
    "their runs are of different code (more than one commit)",
  ]);
});

test("the link the pointer is on is lit: drawn again over the others, brighter and a little wider, its head with it, with no glow; no other is", async () => {
  renderAt(`/missions/${PATH}`);
  const figure = await screen.findByRole("img", { name: "Configurations on the mission ring" });
  const ring = within(figure);
  const looked = () => [...figure.querySelectorAll("[data-looked]")].map((link) => link.getAttribute("aria-label"));
  // A link's line (over its glow, if it has one) and its arrowhead.
  const line = (drawn: Element) => [...drawn.querySelectorAll('path[fill="none"]')].filter((path) => path.getAttribute("stroke") !== "transparent").at(-1)!;
  const head = (drawn: Element) => drawn.querySelector('[aria-label="Its arrowhead"]');
  const links = [...figure.querySelectorAll('[aria-label^="Link "]')];

  expect(looked()).toEqual([]);
  expect(figure.querySelector("[data-lit-link]")).toBeNull();
  // A setting's link, the session file's, and one of the path to the best.
  for (const name of ["Link A0 – A1", "Link A1 – B1", "Link B0 – B1"]) {
    const link = ring.getByLabelText(name);
    const rest = { width: Number(line(link).getAttribute("stroke-width")), glows: link.querySelectorAll('path[fill="none"]').length };
    fireEvent.mouseEnter(link);

    expect(looked()).toEqual([name]);
    const lit = figure.querySelector("[data-lit-link]")!;
    // The same line, in its own dashes: its colour lighter, at full strength, a little wider, and nothing under it
    // (a glow would blur its dashes).
    expect(line(lit).getAttribute("d")).toBe(line(link).getAttribute("d"));
    expect(line(lit).getAttribute("stroke")).toBe(litColour(line(link).getAttribute("stroke")!));
    expect(line(lit).getAttribute("stroke-dasharray")).toBe(line(link).getAttribute("stroke-dasharray"));
    expect(Number(line(lit).getAttribute("stroke-width"))).toBeGreaterThan(rest.width);
    expect(line(lit).getAttribute("stroke-opacity")).toBe("1");
    expect(lit.querySelectorAll('path[fill="none"]').length).toBe(1);
    // Its head, if it has one, with it.
    expect(head(lit)?.getAttribute("d") ?? null).toBe(head(link)?.getAttribute("d") ?? null);
    if (head(lit)) expect(head(lit)!.getAttribute("fill-opacity")).toBe("1");
    // Over every link, and nothing of it takes the pointer from the link under it.
    for (const other of links) expect(other.compareDocumentPosition(lit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lit.getAttribute("pointer-events")).toBe("none");
    // At rest the link itself is as it was.
    expect(Number(line(link).getAttribute("stroke-width"))).toBe(rest.width);
    expect(link.querySelectorAll('path[fill="none"]').length).toBe(rest.glows);

    fireEvent.mouseLeave(link);
    expect(looked()).toEqual([]);
    expect(figure.querySelector("[data-lit-link]")).toBeNull();
  }
});

test("a hovered dot's changes that the ring has no room for are said by its tip: the first of them, and how many more", async () => {
  // A0 with 90 more configurations grown from it, each a long change away: more words than its ring holds.
  const base = overviewAnswer();
  const grown = Array.from({ length: 90 }, (_, index) => 4 + index);
  const frozen = (index: number) => [`encoder.layers.${index}.attention.*`, `encoder.layers.${index}.mlp.*`];
  const overview = overviewAnswer({
    configurations: [...base.configurations, ...grown.map((index) => ({
      ...base.configurations[1]!, experiments: [], score: null, changes: [1], parent: 0, rank: null, key: `train-${index}`,
    }))],
    facts: base.facts.map((fact, at) => ({
      ...fact, values: [...fact.values, ...grown.map((index) => (at === 1 ? { ...fact.values[0]!, value: frozen(index) } : fact.values[0]!))],
    })),
    links: [...base.links, ...grown.map((index) => ({ ...base.links[0]!, b: index, settings: [1], verdict: "unknown", difference: null, better: null }))],
    training_scores: [...base.training_scores, ...grown.map(() => null)],
    training_ranks: [...base.training_ranks, ...grown.map(() => null)],
  });
  renderAt(`/missions/${PATH}`, () => overview);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  const a0 = ring.getByRole("button", { name: /^A0 / });

  fireEvent.mouseEnter(a0);
  fireEvent.mouseMove(a0);

  // Its 92 links: each change written by its link, or counted by the tip.
  const written = ring.queryAllByLabelText(/^Label /).length;
  const lines = [...(await screen.findByRole("tooltip")).children].map((line) => line.textContent!);
  const at = lines.findIndex((line) => line.startsWith("no room on the ring for"));
  const left = Number(/^no room on the ring for (\d+) changes on its links:$/.exec(lines[at]!)![1]);
  expect(written).toBeGreaterThan(0);
  expect(left).toBeGreaterThan(6);
  expect(written + left).toBe(92);
  // The first six said one by one, the way each goes; the rest counted.
  expect(lines.slice(at + 1)).toHaveLength(7);
  for (const line of lines.slice(at + 1, at + 7)) expect(line).toMatch(/^A0 → A\d+: frozen → \["encoder\.layers/);
  expect(lines.at(-1)).toBe(`and ${left - 6} more: a link hovered says its own`);
  // None of what is written is over another.
  const boxes = ring.queryAllByLabelText(/^Label /).map((label) => {
    const rect = label.querySelector("rect")!;
    const [x, y, wide, high] = ["x", "y", "width", "height"].map((name) => Number(rect.getAttribute(name)));
    return { x: x!, y: y!, wide: wide!, high: high! };
  });
  expect(boxes.every((box) => box.wide > 0 && box.high > 0 && Number.isFinite(box.x + box.y))).toBe(true);
  boxes.forEach((box, index) => boxes.slice(index + 1).forEach((other) => {
    expect(box.x < other.x + other.wide && other.x < box.x + box.wide && box.y < other.y + other.high && other.y < box.y + box.high).toBe(false);
  }));
});

test("the path to the best is said step by step under the ring, which writes no change at rest; a step clicked selects its configuration", async () => {
  // A0 → B0 → B1, the best.
  renderAt(`/missions/${PATH}`, () => overviewAnswer({ path: [0, 2, 3], path_links: [1, 3] }));
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  const steps = within(screen.getByRole("group", { name: "The path to the best" }));

  expect(ring.queryAllByLabelText(/^Label /)).toHaveLength(0);
  expect(steps.getAllByRole("button").map((step) => step.textContent)).toEqual([
    expect.stringMatching(/^A0 → B0frozen → \["head\.\*"\]B0 better by 0\.010/),
    expect.stringMatching(/^B0 → B1lr → 3e-4B1 better by 0\.040/),
  ]);
  fireEvent.click(steps.getByRole("button", { name: /^A0 → B0/ }));

  expect(within(screen.getByRole("region", { name: "The selected configuration" })).getByText("B0 · selected")).toBeTruthy();
  expect(ring.getByRole("button", { name: /^B0 / }).getAttribute("aria-pressed")).toBe("true");
  // The tree draws its own: the list is the ring's.
  fireEvent.click(screen.getByRole("radio", { name: "Tree" }));
  await screen.findByRole("img", { name: "Configurations as a tree" });
  expect(screen.queryByRole("group", { name: "The path to the best" })).toBeNull();
});

test("the rings are named quietly by how far out they are: as written, then +1 setting changed", async () => {
  renderAt(`/missions/${PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));

  expect(ring.getByLabelText("Level 1").textContent).toContain("as written");
  expect(ring.getByLabelText("Level 2").textContent).toContain("+1");
});

test("a path to the best through configurations with no score yet is drawn anyway, and said so", async () => {
  renderAt(`/missions/${PATH}`, () => overviewAnswer({ path_scored: false, path_improves: false, path_note: "through configurations with no score yet" }));
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));

  expect(ring.getByLabelText("Link B0 – B1").getAttribute("data-path")).toBe("true");
  expect(screen.getByText(/through configurations with no score yet/)).toBeTruthy();
});

test("every link of the path to the best points along it, toward the best, scored or not; other links only by a verdict", async () => {
  // A0 → B0 → B1, B0 with no score yet: no verdict on either of its links.
  const base = overviewAnswer();
  const unknown = { verdict: "unknown", difference: null, better: null };
  renderAt(`/missions/${PATH}`, () => overviewAnswer({
    configurations: base.configurations.map((configuration, index) => (index === 2 ? { ...configuration, score: null } : configuration)),
    links: base.links.map((link, index) => (index === 1 || index === 2 || index === 3 ? { ...link, ...unknown } : link)),
    path: [0, 2, 3], path_links: [1, 3], path_scored: false, path_improves: false, path_note: "through configurations with no score yet",
  }));
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  const at = (name: string) => {
    const dot = ring.getByRole("button", { name: new RegExp(`^${name} `) });
    return [Number(dot.getAttribute("data-x")), Number(dot.getAttribute("data-y"))] as const;
  };
  // Where an arrowhead is: the middle of its corners.
  const head = (link: string) => {
    const corners = (ring.getByLabelText(`Link ${link}`).querySelector('[aria-label="Its arrowhead"]')!.getAttribute("d")!.match(/-?[\d.]+/g) ?? []).map(Number);
    const xs = corners.filter((_, index) => index % 2 === 0);
    const ys = corners.filter((_, index) => index % 2 === 1);
    return [xs.reduce((sum, x) => sum + x, 0) / xs.length, ys.reduce((sum, y) => sum + y, 0) / ys.length] as const;
  };
  const distance = ([x, y]: readonly [number, number], [u, v]: readonly [number, number]) => Math.hypot(x - u, y - v);

  for (const [from, to] of [["A0", "B0"], ["B0", "B1"]] as const) {
    expect(distance(head(`${from} – ${to}`), at(to))).toBeLessThan(distance(head(`${from} – ${to}`), at(from)));
  }
  // Off the path, no verdict: no arrow; a verdict: its arrow.
  expect(ring.getByLabelText("Link A1 – B1").querySelector('[aria-label="Its arrowhead"]')).toBeNull();
  expect(ring.getByLabelText("Link A0 – A1").querySelector('[aria-label="Its arrowhead"]')).not.toBeNull();
});

test("gold is the best's: its ★ and the path to it, on the ring and in the tree; white is the selected's", async () => {
  renderAt(`/missions/${PATH}`);
  const figure = await screen.findByRole("img", { name: "Configurations on the mission ring" });
  const ring = within(figure);
  // What a mark is drawn in: its line's colour, or its arrowhead's.
  const drawn = (element: Element) => [...element.querySelectorAll("path")]
    .map((path) => (path.getAttribute("fill") === "none" ? path.getAttribute("stroke") : path.getAttribute("fill") ?? path.getAttribute("stroke")))
    .filter((colour) => colour !== "transparent" && colour !== null);
  expect(new Set(drawn(ring.getByLabelText("Link B0 – B1")))).toEqual(new Set([BEST_COLOUR]));
  expect(ring.getByText("★ best").getAttribute("fill")).toBe(BEST_COLOUR);
  const legend = within(ring.getByLabelText("Legend")).getByText("the path to the best").parentElement!;
  expect(legend.querySelector("line")!.getAttribute("stroke")).toBe(BEST_COLOUR);

  fireEvent.click(screen.getByText("Tree"));
  const tree = await screen.findByRole("img", { name: /tree/i });
  expect(within(tree).getByText("★ best").getAttribute("fill")).toBe(BEST_COLOUR);
  expect(tree.querySelectorAll(`path[stroke="${BEST_COLOUR}"]`).length).toBeGreaterThan(0);

  // Every experiment, A0 selected: its lines white, the best's (B1) gold.
  fireEvent.click(within(tree).getByRole("button", { name: /^A0 / }));
  fireEvent.click(screen.getByRole("radio", { name: "Every experiment" }));
  const lines = within(await screen.findByRole("img", { name: "Every experiment across the settings" }));
  expect(new Set(lines.getAllByLabelText(/ of A0$/).flatMap(drawn))).toEqual(new Set(["#ffffff"]));
  expect(new Set(lines.getAllByLabelText(/ of B1$/).flatMap(drawn))).toEqual(new Set([BEST_COLOUR]));
});

test("the best's own dot is gold inside, where the scores' colours end; a worse one's is not, and none is white", async () => {
  renderAt(`/missions/${PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));
  const inside = (name: string) => ring.getByRole("button", { name: new RegExp(`^${name} `) }).querySelector("circle.mo-dot-ring")!.getAttribute("fill");

  expect(inside("B1")).toBe(BEST_COLOUR);
  for (const worse of ["A0", "A1"]) {
    expect(inside(worse)).not.toBe(BEST_COLOUR);
    expect(inside(worse)!.toLowerCase()).not.toBe("#ffffff");
  }
});

test("the ring and the tree can be zoomed into, and fitted back to the whole", async () => {
  renderAt(`/missions/${PATH}`);
  await screen.findByRole("img", { name: "Configurations on the mission ring" });
  for (const view of ["ring", "tree"] as const) {
    if (view === "tree") fireEvent.click(screen.getByText("Tree"));
    const zoom = within(await screen.findByRole("group", { name: `Zoom the ${view === "ring" ? "mission ring" : "tree"}` }));
    const fit = zoom.getByRole("button", { name: "Fit the whole" }) as HTMLButtonElement;
    expect(fit.disabled).toBe(true);
    fireEvent.click(zoom.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(fit.disabled).toBe(false));
    fireEvent.click(fit);
    await waitFor(() => expect(fit.disabled).toBe(true));
  }
});

// -- how runs stand -------------------------------------------------------------------------------

/** The overview with A1's second run still running and B0's second stopped (cancelled). */
function withStates() {
  const plain = overviewAnswer();
  return overviewAnswer({
    experiments: plain.experiments.map((experiment) => (experiment.name === "probes/lr/001" ? { ...experiment, state: "running", status: "running" }
      : experiment.name === "probes/attn/001" ? { ...experiment, state: "stopped", status: "cancelled" } : experiment)),
  });
}

test("a configuration with a run going has waves out of its dot, and every dot with runs says how they stand", async () => {
  renderAt(`/missions/${PATH}`, withStates);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));

  const a1 = within(ring.getByRole("button", { name: /^A1 / }));
  expect(a1.getByLabelText("Running")).toBeTruthy();
  expect(a1.getByLabelText("Its runs: 1 running, 1 finished")).toBeTruthy();
  expect(within(ring.getByRole("button", { name: /^B0 / })).getByLabelText("Its runs: 1 stopped, 1 finished")).toBeTruthy();
  // Every run done: said too (green all round, as Home draws a done experiment).
  expect(within(ring.getByRole("button", { name: /^A0 / })).getByLabelText("Its runs: 2 finished")).toBeTruthy();
  expect(ring.getAllByLabelText("Running")).toHaveLength(1);

  fireEvent.click(screen.getByText("Tree"));
  const tree = within(await screen.findByRole("img", { name: "Configurations as a tree" }));
  expect(tree.getAllByLabelText("Running")).toHaveLength(1);
});

test("the timeline draws a stopped run apart from a running one, says why it stopped, and its legend draws each mark", async () => {
  renderAt(`/missions/${PATH}`, withStates);
  const timeline = within(await screen.findByRole("img", { name: "Mission history" }));

  expect(timeline.getByLabelText("probes/lr/001 running")).toBeTruthy();
  expect(timeline.getByLabelText("probes/attn/001 stopped (cancelled)")).toBeTruthy();
  const legend = within(screen.getByRole("list", { name: "What the marks say" }));
  expect(legend.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "an experiment at its outcome (its colour: how good)", "running: so far", "stopped: so far", "failed", "the best so far",
    "⟳launched from another commit",
  ]);
});

// -- two compared in place ----------------------------------------------------------------------

test("compared with another, the selected configuration shows both scores, the verdict, what they differ in, then opens in Comparisons", async () => {
  const bridge = renderAt(`/missions/${PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));

  fireEvent.click(screen.getByRole("button", { name: "Compare with…" }));
  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));

  const compared = within(await screen.findByRole("region", { name: "B1 compared with A0" }));
  expect(compared.getByLabelText("Their scores").textContent).toMatch(/B1.*0\.750.*A0.*0\.700/);
  await waitFor(() => expect(compared.getByLabelText("The verdict").textContent).toMatch(/^B1 better by 0\.050.* at step 1950/));
  const judged = bridge.asked.find((url) => url.pathname === "/api/v1/missions/overview/verdict")!;
  expect([judged.searchParams.get("a"), judged.searchParams.get("b"), judged.searchParams.get("file")]).toEqual(["train-3", "train-0", PATH]);
  expect(compared.getByLabelText("What they differ in").textContent).toMatch(/session file.*attn\.yaml → train\.yaml.*lr.*frozen/);
  // B1 stays the one selected.
  expect(ring.getByRole("button", { name: /^B1 / }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(compared.getByRole("link", { name: "Open in Comparisons ↗" }));
  await waitFor(() => expect(bridge.router.state.location.pathname).toBe("/comparisons"));
  expect(bridge.router.state.location.search).toMatchObject({ mission: [FIRST, SECOND], seed_groups: true, metric: ["val/acc:max"] });
});

test("a comparison in place is closed, or let go when another configuration is selected", async () => {
  renderAt(`/missions/${PATH}`);
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));

  fireEvent.click(screen.getByRole("button", { name: "Compare with…" }));
  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
  fireEvent.click(within(await screen.findByRole("region", { name: "B1 compared with A0" })).getByRole("button", { name: "Close the comparison" }));
  expect(screen.queryByRole("region", { name: /compared with/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Compare with…" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  expect(await screen.findByRole("region", { name: "B1 compared with A1" })).toBeTruthy();
  fireEvent.click(ring.getByRole("button", { name: /^B0 / }));
  expect(screen.queryByRole("region", { name: /compared with/ })).toBeNull();
});

// -- what else may explain a verdict ------------------------------------------------------------

test("a setting's pairs within the noise are said apart, and code that differs is marked on dots and links and said with the verdict", async () => {
  const base = overviewAnswer();
  renderAt(`/missions/${PATH}`, () => overviewAnswer({
    effects: base.effects.map((effect) => (effect.fact === 0
      ? { ...effect, values: effect.values.map((value, at) => (at === effect.winner ? { ...value, clear: 1 } : value)) } : effect)),
    configurations: base.configurations.map((configuration, index) => (index === 1 ? { ...configuration, commits: ["c1", "c2"] } : configuration)),
    links: base.links.map((link, index) => (index === 0 ? { ...link, cautions: ["code", "spread_borrowed"] } : link)),
  }));

  const lr = within(await screen.findByRole("group", { name: "What lr does" }));
  expect(lr.getByLabelText("lr in its pairs").textContent).toBe("3e-4 better in 2 of 2 pairs, 1 past the noise");
  const ring = within(screen.getByRole("img", { name: "Configurations on the mission ring" }));
  expect(ring.getAllByLabelText("Ran on 2 commits")).toHaveLength(1);
  // The link said to differ in code, and the two between the session files (each launched at its own commit).
  expect(ring.getAllByLabelText("Code differs")).toHaveLength(3);

  // A0 selected, compared with A1: their link's verdict, with what else may explain it.
  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
  fireEvent.click(screen.getByRole("button", { name: "Compare with…" }));
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  const compared = within(await screen.findByRole("region", { name: "A0 compared with A1" }));
  expect(compared.getByLabelText("The verdict").textContent).toMatch(/^A1 better by 0\.030.*past the 0\.005 its noise allows/);
  expect(within(compared.getByLabelText("What else may explain it")).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "their runs are of different code (more than one commit)",
    "a side has one run: its noise is what the other configurations' seeds show",
  ]);
});

test("the best says the configurations it is not clearly better than, and each of them that it is not clearly worse", async () => {
  renderAt(`/missions/${PATH}`, () => overviewAnswer({ rivals: [1] }));
  const ring = within(await screen.findByRole("img", { name: "Configurations on the mission ring" }));

  const selected = within(screen.getByRole("region", { name: "The selected configuration" }));
  expect(selected.getByLabelText("Its rivals").textContent).toBe(" · not clearly better than A1");
  fireEvent.click(ring.getByRole("button", { name: /^A1 / }));
  await waitFor(() => expect(selected.getByLabelText("Its rivals").textContent).toBe(" · not clearly worse than the best"));
  fireEvent.click(ring.getByRole("button", { name: /^A0 / }));
  await waitFor(() => expect(selected.queryByLabelText("Its rivals")).toBeNull());
});

describe("the overview of a mission page left open", () => {
  /** The page with its launches' list folded, its newest launch and every run standing as `now` says. */
  async function opened(now: { state: string; run: string; launches?: string[] }) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const stream = liveEventStream();
    const bridge = fakeBridge((url) => {
      if (url.pathname === "/api/v1/meta") return json(META);
      if (url.pathname === `/api/v1/mission-files/${PATH}`) return json(FILE);
      if (url.pathname === "/api/v1/launch-states/events") return stream.response;
      if (url.pathname === "/api/v1/campaigns") return json([]);
      if (url.pathname === "/api/v1/missions/overview") {
        const answer = overviewAnswer();
        return json({ ...answer, experiments: answer.experiments.map((each) => ({ ...each, state: now.run })) });
      }
      if (url.pathname === "/api/v1/missions") {
        return json({ items: (now.launches ?? [SECOND, FIRST]).map((id) => ({ ...launch(id, "2026-12-05T09:00:00Z"), state: now.state })),
          next_cursor: null, unreachable_hosts: [], warnings: [] });
      }
      return undefined;
    });
    const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [`/missions/${PATH}`] }) });
    render(
      <MantineProvider env="test">
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
            <RouterProvider router={router} />
          </BridgeProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );
    await screen.findByLabelText("The mission in short");
    expect(screen.getByRole("button", { name: /show the list/ }).getAttribute("aria-expanded")).toBe("false");
    let answers = 0;
    const hostAnswers = async () => {
      answers += 1;
      stream.send(message("events", `c${answers}`, { events: [event("launch.states_observed", answers, { host: "cluster", missions: [SECOND], problem: null })], reset: false }));
      await vi.advanceTimersByTimeAsync(1_000);
    };
    return { times: () => overviewAsked(bridge.asked).length, hostAnswers };
  }
  afterEach(() => { vi.useRealTimers(); });

  test("says how its runs stand as their host answers, and reads the overview again only when that changed", async () => {
    const now = { state: "running", run: "running" };
    const { times, hostAnswers } = await opened(now);
    const line = () => screen.getByRole("button", { name: /show the list/ }).textContent;
    expect(line()).toContain("running");
    for (let round = 0; round < 3; round += 1) await hostAnswers();
    expect(times()).toBe(1);

    Object.assign(now, { state: "interrupted", run: "stopped" });
    await hostAnswers();
    await waitFor(() => expect(line()).toContain("stopped"));
    expect(line()).not.toContain("running");
    expect(times()).toBe(2);
    // Nothing goes on any more: it is not read again by itself.
    await vi.advanceTimersByTimeAsync(180_000);
    expect(times()).toBe(2);
  });

  test("reads it again once a minute while a run goes on (its scores grow), and when another launch is made", async () => {
    const now = { state: "running", run: "running", launches: [FIRST] };
    const { times } = await opened(now);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(times()).toBe(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(times()).toBe(2);
    now.launches = [SECOND, FIRST];
    await vi.advanceTimersByTimeAsync(12_000);
    expect(times()).toBe(3);
  });
});
