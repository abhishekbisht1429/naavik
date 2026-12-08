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
import { annotationFilters } from "./AnnotationsPage";
import { targetKey } from "./annotations";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const MISSION = "train-20261129T090000Z-0123456789ab";
const RUN = "01JDX0000000000000000000AB";

type Item = Model<"AnnotationsView">;

/** A bridge keeping annotations as the real one does: each change folded in. */
function annotationStore(initial: Item[]) {
  const items = [...initial];
  return (url: URL, sent: Sent): Response | undefined => {
    if (url.pathname !== "/api/v1/annotations") return undefined;
    if (sent.method === "POST") {
      const change = sent.body as { target: Record<string, string>; kind: string; value: string | null; present: boolean };
      const target = { mission: null, experiment: null, run: null, ...change.target };
      let item = items.find((each) => targetKey(each.target) === targetKey(target));
      if (!item) items.push((item = { target, starred: false, tags: [], note: null, changed: "2026-11-29T12:00:00Z" }));
      if (change.kind === "star") item.starred = change.present;
      if (change.kind === "tag") item.tags = change.present ? [...new Set([...item.tags, String(change.value)])].sort() : item.tags.filter((tag) => tag !== change.value);
      if (change.kind === "note") item.note = change.present ? change.value : null;
      return json(item);
    }
    const starred = url.searchParams.get("starred") === "true";
    const tag = url.searchParams.get("tag");
    return json({ warnings: [], items: items.filter((each) => (!starred || each.starred) && (!tag || each.tags.includes(tag))) });
  };
}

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
  return { bridge, router };
}

const ITEMS: Item[] = [
  { target: { mission: MISSION, experiment: null, run: null }, starred: true, tags: ["baseline"], note: "lr too high", changed: "2026-11-29T10:00:00Z" },
  { target: { mission: MISSION, experiment: "run/seeds/001", run: null }, starred: false, tags: ["diverged"], note: null, changed: "2026-11-29T11:00:00Z" },
  { target: { mission: null, experiment: null, run: RUN }, starred: true, tags: [], note: null, changed: "2026-11-29T11:30:00Z" },
];

test("what is starred and tagged is listed, filtered by the bridge, each linking to its page", async () => {
  const { bridge, router } = renderAt("/annotations", annotationStore(ITEMS));
  const table = await screen.findByRole("table", { name: "Annotated" });
  await waitFor(() => expect(within(table).getAllByRole("row").length).toBe(4));
  expect(within(table).getByRole("link", { name: `${MISSION} run/seeds/001` }).getAttribute("href")).toBe(
    `/launches/${MISSION}/experiments/run/seeds/001`,
  );
  expect(within(table).getByRole("link", { name: RUN }).getAttribute("href")).toBe(`/runs/${RUN}`);
  expect(within(table).getByText("lr too high")).toBeTruthy();

  fireEvent.click(screen.getByLabelText("Only starred"));
  // The table is read again (a new one) for the filters.
  const rows = () => within(screen.getByRole("table", { name: "Annotated" })).getAllByRole("row").length;
  await waitFor(() => expect(rows()).toBe(3));
  expect(router.state.location.search).toEqual({ starred: true });
  expect(bridge.asked.some((url) => url.searchParams.get("starred") === "true")).toBe(true);

  fireEvent.click(within(screen.getByRole("table", { name: "Annotated" })).getByRole("button", { name: `Unstar ${RUN}` }));
  await waitFor(() => expect(rows()).toBe(2));
  const change = bridge.sent.find((item) => item.method === "POST");
  expect(change?.body).toEqual({ target: { run: RUN }, kind: "star", value: null, present: false });
});

test("filters in the address are read strictly", () => {
  expect(annotationFilters({ starred: "1", tag: " baseline ", other: "x" })).toEqual({ starred: true, tag: "baseline" });
  expect(annotationFilters({ starred: "no", tag: "  " })).toEqual({});
});

function missionPage(store: (url: URL, sent: Sent) => Response | undefined, failures: Model<"MissionFailuresView">) {
  return renderAt(`/launches/${MISSION}`, (url, sent) => {
    if (url.pathname === `/api/v1/missions/${MISSION}`) {
      return json({
        warnings: [],
        mission: { mission: MISSION, created: null, host: null, launched_with_host: null, batch_dir: null, description: null,
                   experiment_count: 1, status: "failed", error: null, origin: "local", submitted_from: null, now: null,
                   problem: null, attempts: [] },
        host: { transport: "local", name: "this-machine" },
        problem: null,
        experiments: [{ name: "run/seeds/000", values: "", variant: null, state: "failed (exit 1)", detail: "", attempt: 1,
                        live: false, in_queue: false, waiting: null, config_file: null, blocked_by: null }],
        steps: [],
      });
    }
    if (url.pathname === `/api/v1/missions/${MISSION}/failures`) return json(failures);
    return store(url, sent);
  });
}

test("a mission's page stars, tags and notes it, and groups its failures when asked", async () => {
  const error = "Traceback (most recent call last):\nRuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB";
  const { bridge } = missionPage(annotationStore([]), {
    warnings: [],
    mission: MISSION,
    problem: null,
    groups: [
      { signature: "RuntimeError: CUDA out of memory. Tried to allocate <n> GiB",
        experiments: [{ experiment: "run/seeds/000", attempt: 1, state: "failed (exit 1)", detail: "", error }] },
      { signature: "failed (exit 137)",
        experiments: [{ experiment: "run/seeds/001", attempt: 1, state: "failed (exit 137)", detail: "see logs/run/1_1.out", error: null }] },
    ],
  });
  fireEvent.click(await screen.findByText("More actions"));
  fireEvent.click(await screen.findByRole("button", { name: "Edit mission annotations" }));
  const bar = await screen.findByLabelText(`Annotations of ${MISSION}`);
  fireEvent.click(within(bar).getByRole("button", { name: `Star ${MISSION}` }));
  await waitFor(() => expect(within(bar).getByRole("button", { name: `Unstar ${MISSION}` })).toBeTruthy());
  const tag = within(bar).getByLabelText(`A tag for ${MISSION}`);
  fireEvent.change(tag, { target: { value: " oom " } });
  fireEvent.keyDown(tag, { key: "Enter" });
  expect(await within(bar).findByText("oom")).toBeTruthy();
  fireEvent.change(within(bar).getByLabelText("Note"), { target: { value: "try a smaller batch" } });
  fireEvent.click(within(bar).getByRole("button", { name: "Save note" }));
  await waitFor(() => expect(within(bar).getByRole("button", { name: "Clear note" })).toBeTruthy());
  fireEvent.click(within(bar).getByRole("button", { name: "Remove the tag oom" }));
  await waitFor(() => expect(within(bar).queryByText("oom")).toBeNull());
  const changes = bridge.sent.filter((item) => item.method === "POST").map((item) => item.body);
  expect(changes).toEqual([
    { target: { mission: MISSION }, kind: "star", value: null, present: true },
    { target: { mission: MISSION }, kind: "tag", value: "oom", present: true },
    { target: { mission: MISSION }, kind: "note", value: "try a smaller batch", present: true },
    { target: { mission: MISSION }, kind: "tag", value: "oom", present: false },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Close mission annotations" }));
  const experiments = screen.getByRole("table", { name: "Experiments" });
  expect(within(experiments).getByRole("button", { name: `Star ${MISSION} run/seeds/000` })).toBeTruthy();

  expect(bridge.asked.some((url) => url.pathname.endsWith("/failures"))).toBe(false);      // read only when asked
  const run = screen.getByRole("region", { name: "Experiment Run" });
  fireEvent.click(within(run).getByRole("button", { name: "Common errors" }));
  const groups = await within(run).findByLabelText("Experiment error groups", { selector: "[aria-label]" });
  expect(within(groups).getByText("RuntimeError: CUDA out of memory. Tried to allocate <n> GiB")).toBeTruthy();
  expect(within(groups).getByText("failed (exit 137)")).toBeTruthy();
  // A closed panel is rendered as React's hidden Activity, at idle priority: waited for.
  expect((await within(groups).findByLabelText("An example error: RuntimeError: CUDA out of memory. Tried to allocate <n> GiB", { selector: "pre" })).textContent).toBe(error);
});

test("an empty result from common errors is explained", async () => {
  missionPage(annotationStore([]), { warnings: [], mission: MISSION, problem: null, groups: [] });
  fireEvent.click(await screen.findByRole("button", { name: "Common errors" }));
  expect(await screen.findByText("No experiment errors reported")).toBeTruthy();
});
