import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { RenameMission } from "./RenameMission";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
/** An analysis mission's file: named by when it was made, never after its mission. */
const ANALYSIS = "missions/launch-analysis/probe-sweep-1-20261226T055053Z.yaml";

afterEach(cleanup);
beforeEach(() => localStorage.clear());

/** The bridge's plan of calling the mission of `path` (called `old`) `name`: its file follows when named after it. */
function plan(path: string, old: string, name: string) {
  const follows = path.endsWith(`/${old}.yaml`);
  const after = follows ? path.replace(`${old}.yaml`, `${name}.yaml`) : path;
  return {
    campaign: null, moves: follows ? [{ source: path, destination: after }] : [], rewritten: [], would_write: [],
    movable: true, version: null, history_problem: null, problems: [], mission_names: [{ file: after, old, new: name }],
  };
}

function renderRename(path: string, name: string, onRenamed?: (path: string) => void) {
  const bridge = fakeBridge((url: URL, sent: Sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    const asked = (sent.body as { name?: string } | undefined)?.name ?? "";
    if (url.pathname === "/api/v1/mission-renames/plan") return json(plan(path, name, asked));
    if (url.pathname === "/api/v1/mission-renames") return json({ ...plan(path, name, asked), version: "v1" }, 201);
    return undefined;
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RenameMission path={path} name={name} {...(onRenamed ? { onRenamed } : {})} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return bridge;
}

test("the pencil beside a mission's name renames the mission, its file keeping a name of its own", async () => {
  const onRenamed = vi.fn();
  const bridge = renderRename(ANALYSIS, "probe", onRenamed);
  fireEvent.click(screen.getByRole("button", { name: "Rename the mission" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename the mission probe" });
  const field = within(dialog).getByLabelText(/New name/);
  // It starts as the mission's name, not its file's.
  expect((field as HTMLInputElement).value).toBe("probe");
  const rename = within(dialog).getByRole("button", { name: "Rename" });
  expect(rename.hasAttribute("disabled")).toBe(true);

  fireEvent.change(field, { target: { value: "probe_heads" } });

  expect(await within(dialog).findByText(/Its file keeps its name/)).toBeTruthy();
  expect(within(dialog).getByText("probe-sweep-1-20261226T055053Z")).toBeTruthy();
  await waitFor(() => expect(rename.hasAttribute("disabled")).toBe(false));
  fireEvent.click(rename);

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(bridge.sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/mission-renames")?.body)
    .toEqual({ path: ANALYSIS, name: "probe_heads" });
  // Nothing asked the file to be renamed, and the page stays on the same file.
  expect(bridge.sent.some((item) => item.url.pathname.startsWith("/api/v1/file-renames"))).toBe(false);
  expect(onRenamed).not.toHaveBeenCalled();
});

test("a mission named as its file takes its file along, and the page follows it", async () => {
  const onRenamed = vi.fn();
  renderRename("missions/sweep.yaml", "sweep", onRenamed);
  fireEvent.click(screen.getByRole("button", { name: "Rename the mission" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename the mission sweep" });

  fireEvent.change(within(dialog).getByLabelText(/New name/), { target: { value: "grid" } });

  expect(await within(dialog).findByText(/Its file, named after it, is renamed too/)).toBeTruthy();
  const rename = within(dialog).getByRole("button", { name: "Rename" });
  await waitFor(() => expect(rename.hasAttribute("disabled")).toBe(false));
  fireEvent.click(rename);
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("missions/grid.yaml"));
});
