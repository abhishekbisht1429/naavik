/** Home's tags: each dot's tags in Home's style (their colours, said on hover); the tags' pills; a dot's tags in its
 * side panel, put on and taken off there (`/tags/members`). */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import type { Graph, GraphNode } from "../../ui/graphs";
import { homeGraphStyle } from "./homeGraphStyle";
import { NodeTags, type Tag, TagPills, tagsByNode, useSpotlight } from "./tags";

afterEach(cleanup);

const FILE: GraphNode = {
  id: "file:sessions/small.yaml", kind: "session", label: "sessions/small.yaml",
  data: { type: "file", path: "sessions/small.yaml", kind: "session", problem: null, session_type: "training", modified: null,
    runs_session_types: null, declared_name: null, campaign: null, shared: false, subfolder: "" },
};
const GRAPH = { kinds: ["session"], relations: [], problems: [], nodes: [FILE], edges: [] } as Graph;
const TAGS: Tag[] = [
  { name: "baseline", colour: "#f7aafe", description: "", members: [FILE.id], gone: [] },
  { name: "ablation", colour: "#7df9ff", description: "", members: [FILE.id, "launch:gone"], gone: [] },
  { name: "later", colour: "#a86b02", description: "", members: [], gone: [] },
];

test("Home's style gives a dot its tags' colours in their order and says them on hover", () => {
  const style = homeGraphStyle(GRAPH, tagsByNode(TAGS));
  expect(style.tags!(FILE)).toEqual(["#f7aafe", "#7df9ff"]);
  expect(style.says(FILE).at(-1)).toBe("tags: baseline, ablation");
  const untagged = homeGraphStyle(GRAPH);
  expect(untagged.tags!(FILE)).toEqual([]);
  expect(untagged.says(FILE).some((line) => line.startsWith("tags:"))).toBe(false);
});

test("a pill per tag, with how many it is on; a click lights it, another stops", () => {
  const changed = vi.fn();
  render(<MantineProvider><TagPills tags={TAGS} lit={["ablation"]} onChange={changed} /></MantineProvider>);
  expect(screen.getByRole("button", { name: "ablation" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("baseline · 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "baseline" }));
  expect(changed).toHaveBeenLastCalledWith(["ablation", "baseline"]);
  fireEvent.click(screen.getByRole("button", { name: "ablation" }));
  expect(changed).toHaveBeenLastCalledWith([]);
  cleanup();
  render(<MantineProvider><TagPills tags={[]} lit={[]} onChange={changed} /></MantineProvider>);
  expect(screen.queryByRole("group", { name: "Tags" })).toBeNull();
});

test("a dot's side panel lists its tags, takes one off and puts another on", async () => {
  const bridge = fakeBridge((url) => (url.pathname === "/api/v1/tags/members" ? json({ items: TAGS, steps: { undo: null, redo: null } })
    : url.pathname === "/api/v1/tags" ? json({ items: TAGS, steps: { undo: null, redo: null } }) : undefined));
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <NodeTags node={FILE} tags={TAGS} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  expect(screen.getByRole("button", { name: "Take baseline off" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Take ablation off" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Take later off" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Take baseline off" }));
  await waitFor(() => expect(bridge.sent.at(-1)?.body).toEqual({ name: "baseline", nodes: [FILE.id], present: false }));
  const input = screen.getByPlaceholderText("+ Tag…");
  fireEvent.change(input, { target: { value: "best" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(bridge.sent.filter((each) => each.method === "POST").at(-1)?.body)
    .toEqual({ name: "best", nodes: [FILE.id], present: true }));
});

test("lighting a tag lights what it selects and the launch of each experiment in it; another lit keeps those lit while it is read", async () => {
  const experiment: GraphNode = { id: "experiment:run-1/j/r/000", kind: "experiment", label: "000",
    data: { type: "experiment", launch: "run-1", state: "done", values: null, campaign: null } as never };
  const graph = { ...GRAPH, nodes: [FILE, experiment] } as Graph;
  let answerLater: (response: Response) => void = () => {};
  const bridge = fakeBridge((url) => {
    if (url.pathname !== "/api/v1/tags/members") return undefined;
    if (url.searchParams.get("name") === "baseline") return json({ items: [{ node: experiment.id, direct: true }] });
    return new Promise<Response>((resolve) => { answerLater = resolve; });
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>{children}</BridgeProvider>
    </QueryClientProvider>
  );
  const { result, rerender } = renderHook(({ names }) => useSpotlight(graph, names), { wrapper, initialProps: { names: [] as string[] } });
  expect(result.current).toBeNull();
  rerender({ names: ["baseline"] });
  expect(result.current).toBeNull();
  await waitFor(() => expect(result.current).toEqual([experiment.id, "launch:run-1"]));
  rerender({ names: ["baseline", "ablation"] });
  await waitFor(() => expect(bridge.asked.some((url) => url.searchParams.get("name") === "ablation")).toBe(true));
  expect(result.current).toEqual([experiment.id, "launch:run-1"]);
  answerLater(json({ items: [{ node: FILE.id, direct: true }] }));
  await waitFor(() => expect(result.current).toEqual([experiment.id, FILE.id, "launch:run-1"]));
  rerender({ names: [] });
  expect(result.current).toBeNull();
});
