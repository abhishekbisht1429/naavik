/** Home's tags: each dot's tags said on hover; the tags lit, each in a colour of its own; the tags' pills; a dot's
 * tags in its side panel, put on and taken off there (`/tags/members`); what the tags lit light, with their glows. */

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
import { lightTag, type LitTag, NodeTags, type Tag, TagPills, tagsByNode, useSpotlight } from "./tags";

afterEach(cleanup);

const FILE: GraphNode = {
  id: "file:sessions/small.yaml", kind: "session", label: "sessions/small.yaml",
  data: { type: "file", path: "sessions/small.yaml", kind: "session", problem: null, session_type: "training", modified: null,
    runs_session_types: null, declared_name: null, campaign: null, shared: false, subfolder: "" },
};
const GRAPH = { kinds: ["session"], relations: [], problems: [], nodes: [FILE], edges: [] } as Graph;
const [LIME, VIOLET, ORANGE, SKY] = ["#8cf834", "#d972f8", "#f87f02", "#50d0f2"];
const PALETTE = [LIME, VIOLET, ORANGE, SKY];
const TAGS: Tag[] = [
  { name: "baseline", colour: LIME, description: "", members: [FILE.id], gone: [] },
  { name: "ablation", colour: VIOLET, description: "", members: [FILE.id, "launch:gone"], gone: [] },
  { name: "later", colour: ORANGE, description: "", members: [], gone: [] },
];

test("Home's style says a dot's tags on hover", () => {
  expect(homeGraphStyle(GRAPH, tagsByNode(TAGS)).says(FILE).at(-1)).toBe("tags: baseline, ablation");
  expect(homeGraphStyle(GRAPH).says(FILE).some((line) => line.startsWith("tags:"))).toBe(false);
});

test("a tag lit takes its own colour when free, else the first free; one turned off recolours none; no more than the colours", () => {
  const lit = (...tags: [string, string][]) => tags.reduce<LitTag[] | null>(
    (sofar, [name, colour]) => sofar && lightTag(sofar, { name, colour }, PALETTE), []);
  expect(lit(["a", ORANGE], ["b", ORANGE], ["c", LIME])).toEqual([
    { name: "a", colour: ORANGE }, { name: "b", colour: LIME }, { name: "c", colour: VIOLET }]);
  const without = lit(["a", ORANGE], ["b", ORANGE])!.filter((tag) => tag.name !== "a");
  expect(without).toEqual([{ name: "b", colour: LIME }]);
  expect(lightTag(without, { name: "a", colour: ORANGE }, PALETTE)).toEqual([...without, { name: "a", colour: ORANGE }]);
  expect(lit(["a", "#123456"])).toEqual([{ name: "a", colour: LIME }]);
  const full = lit(["a", SKY], ["b", SKY], ["c", SKY], ["d", SKY])!;
  expect(new Set(full.map((tag) => tag.colour))).toEqual(new Set(PALETTE));
  expect(lightTag(full, { name: "e", colour: SKY }, PALETTE)).toBeNull();
  expect(lightTag(full, { name: "b", colour: SKY }, PALETTE)).toEqual(full);
});

test("a pill per tag, with how many it is on; a click lights it in a colour of its own, another stops; none past four", () => {
  const changed = vi.fn();
  render(<MantineProvider><TagPills tags={TAGS} lit={[{ name: "ablation", colour: LIME }]} palette={PALETTE} onChange={changed} /></MantineProvider>);
  expect(screen.getByRole("button", { name: "ablation" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("baseline · 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "baseline" }));
  expect(changed).toHaveBeenLastCalledWith([{ name: "ablation", colour: LIME }, { name: "baseline", colour: VIOLET }]);
  fireEvent.click(screen.getByRole("button", { name: "ablation" }));
  expect(changed).toHaveBeenLastCalledWith([]);
  cleanup();
  changed.mockClear();
  const four = ["w", "x", "y", "z"].map((name, at) => ({ name, colour: PALETTE[at]! }));
  render(<MantineProvider><TagPills tags={TAGS} lit={four} palette={PALETTE} onChange={changed} /></MantineProvider>);
  fireEvent.click(screen.getByRole("button", { name: "later" }));
  expect(changed).not.toHaveBeenCalled();
  cleanup();
  render(<MantineProvider><TagPills tags={[]} lit={[]} palette={PALETTE} onChange={changed} /></MantineProvider>);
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

test("lighting a tag lights what it selects in its colour and the launch of each experiment in it unglowing; another lit keeps those lit while it is read", async () => {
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
  const { result, rerender } = renderHook(({ lit }) => useSpotlight(graph, lit), { wrapper, initialProps: { lit: [] as LitTag[] } });
  expect(result.current).toBeNull();
  const baseline = { name: "baseline", colour: SKY };
  rerender({ lit: [baseline] });
  expect(result.current).toBeNull();
  const first = new Map([[experiment.id, [SKY]], ["launch:run-1", []]]);
  await waitFor(() => expect(result.current).toEqual(first));
  rerender({ lit: [baseline, { name: "ablation", colour: LIME }] });
  await waitFor(() => expect(bridge.asked.some((url) => url.searchParams.get("name") === "ablation")).toBe(true));
  expect(result.current).toEqual(first);
  answerLater(json({ items: [{ node: FILE.id, direct: true }, { node: experiment.id, direct: false }] }));
  await waitFor(() => expect(result.current).toEqual(new Map([[experiment.id, [SKY, LIME]], [FILE.id, [LIME]], ["launch:run-1", []]])));
  rerender({ lit: [] });
  expect(result.current).toBeNull();
});
