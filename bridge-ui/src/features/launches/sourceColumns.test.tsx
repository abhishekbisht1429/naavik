/** A launch's runs that started from other runs' checkpoints: what those runs differ in are columns of the tree from
 * the start, any other setting of theirs is offered under a heading of its own, and a checkpoint is written as the run
 * that saved it. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import type { Model } from "../../api/models";
import { fakeBridge, json } from "../../api/testing";
import { overviewAnswer } from "../comparisons/overview/overviewTesting";
import type { Listed } from "./checkpointSelection";
import { runsOfListing } from "./experimentTree";
import { withSettings } from "./listedForTests";
import { RunsTree } from "./RunsTree";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const TUNE = "finetuning-20261220T090000Z-00000000000a";
const PRETRAINED = "pretraining_using_dct_loss-20261218T090000Z-00000000000b";
const FIRST = 5;
const NAMES = [0, 1, 2, 3].map((at) => `tune/default/00${at}`);
const SOURCES = [0, 1, 2, 3].map((at) => `default/sweep/00${FIRST + at}`);
const path = (at: number) => `/runs/${PRETRAINED}/experiments/${SOURCES[at]}/checkpoints/2000`;
const AT = "import_components.backbone.checkpoint";

type StartedFrom = Model<"StartedFromView">;
const from = (at: number, setting = AT): StartedFrom => ({
  at: setting, path: path(at), experiment: `experiment:${PRETRAINED}/${SOURCES[at]}`, launch: PRETRAINED, name: SOURCES[at]!, iteration: 2000,
});

/** Four fine-tuning runs apart by the checkpoint they started from alone (`given`: how each names it). */
const listed = (given: (at: number) => string = path): Listed => ({
  warnings: [], mission: TUNE, where: "here",
  experiments: NAMES.map((experiment, at) => withSettings({
    experiment, variant: [{ address: { path: ["import_components", "backbone", "checkpoint"] }, value: given(at) }],
    checkpoints: [{ path: `/p/${at}`, iteration: 100, total_iterations: 100, created_at: null }],
  })),
});

const overview = (startedFrom: (at: number) => StartedFrom[]) => {
  const base = overviewAnswer();
  return { ...base, experiments: NAMES.map((name, at) => ({
    ...base.experiments[0]!, experiment: `experiment:${TUNE}/${name}`, launch: TUNE, name, started_from: startedFrom(at),
  })) };
};

const fact = (component: string | null, setting: string[], ...values: unknown[]) => ({
  component, path: setting, address: "",
  values: values.map((value) => ({ value, present: true, default: false, origin: { kind: "vary", file: null, at: null, as_written: null } })),
});
/** The runs started from: they differ in lr and in batch_size, and share their depth. */
const sources: Model<"ConfigComparisonView"> = {
  experiments: SOURCES.map((name) => `experiment:${PRETRAINED}/${name}`), groups: [], components: [], defaults_filled: true, problems: [], within: [],
  varying: [fact("optimizer", ["optimizer", "kwargs", "lr"], 0.1, 0.1, 0.01, 0.01), fact("data_manager", ["batch_size"], 16, 32, 16, 32)],
  shared: [fact("model", ["depth"], 12, 12, 12, 12)],
};

function show({ runs = listed(), startedFrom = (at: number) => [from(at)], comparing = false }: {
  runs?: Listed; startedFrom?: (at: number) => StartedFrom[]; comparing?: boolean;
} = {}) {
  const asked: string[] = [];
  const bridge = fakeBridge((url) => {
    if (url.pathname === "/api/v1/missions/overview") return json(overview(startedFrom));
    if (url.pathname !== "/api/v1/comparisons/config") return undefined;
    asked.push(...url.searchParams.getAll("target"));
    return json(sources);
  });
  const tree = render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RunsTree runs={runsOfListing(runs)} comparing={comparing} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { asked, ...tree };
}

const levels = () => screen.queryAllByRole("button", { name: /^Level / }).map((heading) => heading.getAttribute("aria-label")!.replace(/^Level ([^:]+).*$/, "$1"));
const nodes = (name: RegExp) => screen.queryAllByRole("treeitem", { name }).map((node) => node.getAttribute("aria-label"));

test("what the runs started from differ in are columns from the start, each run under its source's values", async () => {
  const { asked } = show();
  await waitFor(() => expect(levels()).toEqual(expect.arrayContaining(["source lr", "source batch_size"])));
  expect(levels()).toHaveLength(3);                                       // and the checkpoint, its own setting
  expect(asked).toEqual(SOURCES.map((name) => `experiment:${PRETRAINED}/${name}`));
  expect(nodes(/^source lr /)).toEqual(["source lr 0.01, 2 runs", "source lr 0.1, 2 runs"]);
  for (const name of NAMES) expect(nodes(new RegExp(name))).toHaveLength(1);           // open: every run is in view
});

test("a checkpoint is written as the run that saved it, its path on hover; so is one named by its reference", async () => {
  const { unmount } = show();
  expect(await screen.findByRole("treeitem", { name: /pretraining_using_dct_loss sweep\/008/ })).toBeTruthy();
  expect(screen.getByRole("treeitem", { name: /loss sweep\/008/ }).querySelector("title")!.textContent).toContain(path(3));
  unmount();
  show({ runs: listed((at) => `launch:${PRETRAINED}/${SOURCES[at]}@2000`) });
  expect(await screen.findByRole("treeitem", { name: /pretraining_using_dct_loss sweep\/008/ })).toBeTruthy();
});

test("a source's column hidden stays hidden, and any other setting of the sources is offered under their heading", async () => {
  const { unmount } = show();
  fireEvent.click(await screen.findByRole("button", { name: "Split no more by source batch_size" }));
  expect(levels()).not.toContain("source batch_size");
  unmount();
  show();
  expect(await screen.findByRole("button", { name: "Show the source batch_size column" })).toBeTruthy();
  expect(levels()).not.toContain("source batch_size");

  fireEvent.click(screen.getByRole("button", { name: "Add column" }));
  const menu = await screen.findByRole("menu");
  expect(within(menu).getByText("Of the run it started from")).toBeTruthy();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Split by source depth too" }));
  await waitFor(() => expect(levels()).toContain("source depth"));
});

test("runs that started from several checkpoints have a column for each place one was given", async () => {
  show({ startedFrom: (at) => [from(at), from((at + 1) % 4, "import_components.decoder.checkpoint")] });
  await waitFor(() => expect(levels()).toEqual(expect.arrayContaining(["backbone source lr", "decoder source lr"])));
});

test("runs that started from nothing are drawn as they are, nothing more asked", async () => {
  const { asked } = show({ startedFrom: () => [] });
  await waitFor(() => expect(nodes(/tune\/default/)).toHaveLength(4));
  expect(levels()).toHaveLength(1);
  expect(asked).toEqual([]);
});

test("a column's heading offers to move it and to hide it", async () => {
  show();
  await screen.findByRole("button", { name: /^Level source lr/ });
  const before = levels();
  fireEvent.keyDown(screen.getByRole("button", { name: new RegExp(`^Level ${before[0]}`) }), { key: "Enter" });
  expect((await screen.findByRole("menuitem", { name: "Move left" })).hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("menuitem", { name: /^Compare by/ })).toBeNull();          // in a dialog: nowhere to go
  fireEvent.click(screen.getByRole("menuitem", { name: "Move right" }));
  expect(levels()).toEqual([before[1], before[0], before[2]]);
  fireEvent.keyDown(screen.getByRole("button", { name: /^Level source lr/ }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Hide column" }));
  expect(levels()).not.toContain("source lr");
});
