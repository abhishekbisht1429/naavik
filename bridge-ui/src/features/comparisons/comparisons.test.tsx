import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";

type Asked = Sent & { url: URL };
import { routeTree } from "../../app/router";
import { overviewLink } from "./overview/overviewAddress";
import { launchOf } from "./overview/overviewPageTesting";

afterEach(cleanup);

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };

function renderAt(path: string, answer: (url: URL, sent: Sent) => Response | undefined) {
  const bridge = fakeBridge((url, sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/missions") return json({ items: [{ mission: "sweep-1" }, { mission: "sweep-2" }], next_cursor: null, unreachable_hosts: [], warnings: [] });
    return answer(url, sent);
  });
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
  return { router, sent: bridge.sent };
}

const overviews = (sent: Asked[]) => sent.filter((request) => request.url.pathname === "/api/v1/missions/overview");

test("with nothing picked the page says what to pick and asks nothing", async () => {
  const { sent } = renderAt("/comparisons", () => undefined);
  expect(await screen.findByText("Pick launches or tags to compare.")).toBeTruthy();
  expect(overviews(sent)).toHaveLength(0);
});

test("each launch compared links up to its mission's overview, opened on the first run picked of it", async () => {
  const file = "campaigns/vit/missions/sweep.yaml";
  const status = {
    mission: { ...launchOf("sweep-1", "2026-12-01T09:00:00Z"), launched_file: file, file_now: file },
    host: { transport: "ssh", name: "cluster" }, problem: null, warnings: [], experiments: [], steps: [],
  };
  const { router } = renderAt("/comparisons?mission=sweep-1&experiment=sweep-1%2Fprobes%2Flr%2F001&metric=loss%3Amin", (url) =>
    url.pathname === "/api/v1/missions/sweep-1" ? json(status) : undefined,
  );

  const up = await screen.findByRole("link", { name: /^The overview of mission / });

  expect(up.getAttribute("href")).toBe(router.buildLocation(overviewLink(file, { experiment: "sweep-1/probes/lr/001" })).href);
});
