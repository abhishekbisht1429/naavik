import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider, useDomain } from "../../api/hooks";
import { fakeBridge, json, type Sent } from "../../api/testing";
import { RenameFile } from "./RenameFile";

const META = { naavik_version: "0.9", api_version: 1, repository: "/work/repo" };
const PATH = "missions/sweep.yaml";

afterEach(cleanup);
beforeEach(() => localStorage.clear());

function plan(name: string, problems: string[] = []) {
  return {
    campaign: null, moves: problems.length ? [] : [{ source: PATH, destination: `missions/${name}.yaml` }],
    rewritten: [], would_write: [], movable: problems.length === 0, version: null, history_problem: null,
    problems: problems.map((message) => ({ message, code: "invalid", location: null })),
    mission_names: problems.length ? [] : [{ file: `missions/${name}.yaml`, old: "sweep", new: name }],
  };
}

function renderRename(props: { disabled?: string | null; onRenamed?: (path: string) => void } = {}) {
  const bridge = fakeBridge((url: URL, sent: Sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    const name = (sent.body as { name?: string } | undefined)?.name ?? "";
    const answer = name.includes("/") ? plan(name, [`${PATH}: '${name}' is not a file name`]) : plan(name);
    if (url.pathname === "/api/v1/file-renames/plan") return json(answer);
    if (url.pathname === "/api/v1/file-renames") return json({ ...answer, version: "v1" }, 201);
    return undefined;
  });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider>
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <RenameFile path={PATH} {...props} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return bridge;
}

test("a file is renamed as planned, its mission's name and its pin following it", async () => {
  localStorage.setItem("naavik.pinnedFiles.v1:/work/repo", JSON.stringify([PATH]));
  const onRenamed = vi.fn();
  const bridge = renderRename({ onRenamed });
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename sweep" });
  const field = within(dialog).getByLabelText(/New name/);
  expect((field as HTMLInputElement).value).toBe("sweep");
  const rename = within(dialog).getByRole("button", { name: "Rename" });
  expect(rename.hasAttribute("disabled")).toBe(true);

  fireEvent.change(field, { target: { value: "grid" } });

  expect(await within(dialog).findByText(`${PATH} → missions/grid.yaml`)).toBeTruthy();
  expect(within(dialog).getByText(/The mission's name, which starts its launches' IDs, changes too/)).toBeTruthy();
  await waitFor(() => expect(rename.hasAttribute("disabled")).toBe(false));
  fireEvent.click(rename);
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("missions/grid.yaml"));
  expect(bridge.sent.find((item) => item.method === "POST" && item.url.pathname === "/api/v1/file-renames")?.body)
    .toEqual({ path: PATH, name: "grid" });
  expect(JSON.parse(localStorage.getItem("naavik.pinnedFiles.v1:/work/repo") ?? "[]")).toEqual(["missions/grid.yaml"]);
});

test("a name the plan refuses says why and cannot be used", async () => {
  renderRename();
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename sweep" });

  fireEvent.change(within(dialog).getByLabelText(/New name/), { target: { value: "../grid" } });

  expect(await within(dialog).findByText(/is not a file name/)).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Rename" }).hasAttribute("disabled")).toBe(true);
});

test("renaming says why it cannot be done now", async () => {
  renderRename({ disabled: "Save or discard the changes first" });
  const button = screen.getByRole("button", { name: "Rename" });
  expect(button.hasAttribute("disabled")).toBe(true);
});

/** What a page drawing the graph of files and launches (Home, the map) shows of it. */
function GraphNames() {
  const graph = useDomain("/api/v1/graphs/file-and-launch", {});
  return <ul aria-label="In the graph">{graph.data?.nodes.map((node) => <li key={node.id}>{node.label}</li>)}</ul>;
}

test("right after a rename, a graph of the files shown with it has the new name", async () => {
  let path = PATH;
  const bridge = fakeBridge((url: URL, sent: Sent) => {
    if (url.pathname === "/api/v1/meta") return json(META);
    if (url.pathname === "/api/v1/graphs/file-and-launch") {
      return json({ kinds: ["mission"], relations: [], problems: [], edges: [], nodes: [{ id: `file:${path}`, kind: "mission", label: path, data: {} }] });
    }
    if (url.pathname === "/api/v1/file-renames/plan") return json(plan((sent.body as { name: string }).name));
    if (url.pathname === "/api/v1/file-renames") {
      path = "missions/grid.yaml";
      return json({ ...plan("grid"), version: "v1" }, 201);
    }
    return undefined;
  });
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <GraphNames />
          <RenameFile path={PATH} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  const shown = screen.getByRole("list", { name: "In the graph" });
  expect(await within(shown).findByText(PATH)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename sweep" });
  fireEvent.change(within(dialog).getByLabelText(/New name/), { target: { value: "grid" } });
  const rename = within(dialog).getByRole("button", { name: "Rename" });
  await waitFor(() => expect(rename.hasAttribute("disabled")).toBe(false));
  fireEvent.click(rename);
  expect(await within(shown).findByText("missions/grid.yaml")).toBeTruthy();
});
