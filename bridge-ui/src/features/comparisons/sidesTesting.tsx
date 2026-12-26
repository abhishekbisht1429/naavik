/** The Comparisons page with sides compared, rendered as the app routes it over a fake bridge, and the parts a sides
 * answer is made of: for tests of what each layout shows. The overview is the small one of `overviewTesting` (two
 * launches; configurations A0, A1 of the first and B0, B1 of the second; keys `train-0` to `train-3`). */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { routeTree } from "../../app/router";
import { FIRST, overviewAnswer, SECOND } from "./overview/overviewTesting";
import type { Overview } from "./overview/overview";
import type { Against, SideRead, Sides } from "./sides";
import type { ComparisonSearch } from "./search";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

/** The test overview as of targets picked (of no one mission file). */
export const OVERVIEW: Overview = { ...overviewAnswer(), file: null, targets: [`launch:${FIRST}`, `launch:${SECOND}`] };

export const verdict = (difference: number, better: number | null, cautions: string[] = []) => ({
  verdict: better === null ? "about" : "better", difference, noise: 0.002, step: null, better, margin: 0.0049, cautions,
});

/** A side with runs of `cells` (two runs each); `more`: what else is said of it. */
export function sideOf(name: string, launch: string, cells: number[], best: number | null, more: Partial<SideRead> = {}): SideRead {
  return {
    name, picks: [], experiments: cells.flatMap((cell) => [`experiment:${launch}/c${cell}/000`, `experiment:${launch}/c${cell}/001`]),
    elsewhere: [], unplaced: [], runs: "training", shape: cells.length > 1 ? "set" : cells.length ? "point" : "no_runs", cells, files: [], best,
    low: null, high: null, not_here: [], ...more,
  };
}

/** The runs of configuration `train-<key>` in `launch`, scored `mean`. */
export const cellOf = (key: number, launch: string, mean: number) => ({
  configuration: `train-${key}`, experiments: [`experiment:${launch}/c${key}/000`, `experiment:${launch}/c${key}/001`], score: { mean, std: 0.002, n: 2 },
});

export const FACTS = [
  { component: "optimizer", path: ["optimizer", "kwargs", "lr"], address: "optimizer: optimizer.kwargs.lr" },
  { component: "fine_tuned_model", path: ["frozen"], address: "fine_tuned_model: frozen" },
];

/** A setting's value on a side, set by `file`. */
export const valueOf = (given: unknown, file: string, kind = "session") => ({
  value: given, present: true, default: false, origin: { kind, file, at: null, as_written: null }, node: `file:${file}`,
});

/** How a side reads against the baseline; `more`: its reading. */
export function against(reading: string, more: Partial<Against> = {}): Against {
  return {
    related: { kind: "side_by_side", common: [], stages: [], shared: ["file:missions/sweep.yaml"] }, reading, verdict: null, matched: null,
    within: null, reason: null, apart: [], mixed: [], ...more,
  };
}

/** A sides answer scored by val/acc, of `given`. */
export function sidesAnswer(given: Pick<Sides, "sides" | "cells" | "against"> & Partial<Sides>): Sides {
  return {
    warnings: [], outcome: { tag: "val/acc", reading: "mean_last_n", higher_is_better: true, last_n: 5 }, tags: ["val/acc"], baseline: 0, upto: null,
    facts: FACTS, starts: [], differences: [], components: [], shared: [], problems: [], ...given,
  };
}

/** The Comparisons page's address for `search`, as the app writes it. */
export function comparisonsPath(search: Partial<ComparisonSearch>): string {
  return `/comparisons?${Object.entries(search).map(([key, value]) => `${key}=${encodeURIComponent(JSON.stringify(value))}`).join("&")}`;
}

/** The app at `path`; the sides answered by `sides` (given what was asked: in the address, or in a body), the
 * overview by `overview` (undefined: the bridge has none), anything else by `answer`. */
export function renderComparisons(path: string, sides: (asked: { side: string[]; baseline: string | null }) => Sides | undefined,
  { overview = () => OVERVIEW, answer = () => undefined }: {
    overview?: (url: URL) => Overview | undefined; answer?: (url: URL, sent: Sent) => Response | undefined;
  } = {}) {
  const bridge = fakeBridge((url, sent) => {
    const own = answer(url, sent);
    if (own) return own;
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/missions") return json({ items: [], next_cursor: null, unreachable_hosts: [], warnings: [] });
    if (url.pathname === "/api/v1/tags") return json({ items: [], warnings: [] });
    if (url.pathname === "/api/v1/missions/overview") {
      const found = overview(url);
      return found ? json(found) : undefined;
    }
    if (url.pathname === "/api/v1/comparisons/sides") {
      const body = sent.body as { side: string[]; baseline?: string | null } | undefined;
      const found = sides(body ? { side: body.side, baseline: body.baseline ?? null }
        : { side: url.searchParams.getAll("side"), baseline: url.searchParams.get("baseline") });
      return found ? json(found) : undefined;
    }
    return undefined;
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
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
  /** What the sides were asked by, each time. */
  const askedSides = () => bridge.sent.filter((each) => each.url.pathname === "/api/v1/comparisons/sides").map((each) => {
    const body = each.body as { side: string[]; baseline?: string | null } | undefined;
    return body ? { side: body.side, baseline: body.baseline ?? null } : { side: each.url.searchParams.getAll("side"), baseline: each.url.searchParams.get("baseline") };
  });
  return { ...bridge, router, askedSides };
}

export { FIRST, SECOND };
