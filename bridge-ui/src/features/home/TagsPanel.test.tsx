/** Home's Tags panel, opened from the Tags button among the graph's controls: a row per tag that lights it, in a colour of its own, or turns it off (no more than the colours
 * lit); hovering over a row shows only that tag; each tag renamed, described, recoloured and deleted from its menu; a
 * new tag made; changes undone and redone. */

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { bridgeClient } from "../../api/client";
import { BridgeProvider } from "../../api/hooks";
import { fakeBridge, json } from "../../api/testing";
import type { LitTag, Tag } from "./tags";
import { TagsMenu, TagsPanel, type TagsPanelProps } from "./TagsPanel";

afterEach(cleanup);

const PALETTE = [{ name: "lime", colour: "#8cf834" }, { name: "violet", colour: "#d972f8" }, { name: "orange", colour: "#f87f02" },
  { name: "sky", colour: "#50d0f2" }];
const [LIME, VIOLET, ORANGE, SKY] = PALETTE.map((each) => each.colour) as [string, string, string, string];

/** A bridge keeping tags as `/tags` does, each change answering the tags after it. */
function tagsBridge(start: Tag[]) {
  let tags = start.map((tag) => ({ ...tag }));
  let steps = { undo: null as string | null, redo: null as string | null };
  const listed = () => json({ items: tags, steps, palette: PALETTE });
  const bridge = fakeBridge((url, sent) => {
    const body = sent.body as Record<string, string> | undefined;
    if (url.pathname === "/api/v1/tags" && sent.method === "GET") return listed();
    if (sent.method !== "POST") return undefined;
    if (url.pathname === "/api/v1/tags") tags = [...tags, { name: body!.name!, colour: LIME, description: "", members: [], gone: [] }];
    else if (url.pathname === "/api/v1/tags/edit") {
      const colour = PALETTE.find((each) => each.name === body!.colour)?.colour;
      tags = tags.map((tag) => (tag.name !== body!.name ? tag : { ...tag, name: body!.rename_to ?? tag.name, colour: colour ?? tag.colour,
        description: body!.description ?? tag.description }));
    } else if (url.pathname === "/api/v1/tags/delete") tags = tags.filter((tag) => tag.name !== body!.name);
    else if (url.pathname === "/api/v1/tags/undo") steps = { undo: null, redo: "the last change" };
    else if (url.pathname === "/api/v1/tags/redo") steps = { undo: "the last change", redo: null };
    else return undefined;
    if (!url.pathname.endsWith("do")) steps = { undo: "the last change", redo: null };
    return listed();
  });
  return bridge;
}

const TAGS: Tag[] = [
  { name: "baseline", colour: ORANGE, description: "the reference", members: ["file:a.yaml"], gone: [] },
  { name: "ablation", colour: ORANGE, description: "", members: ["file:a.yaml", "file:b.yaml"], gone: [] },
  { name: "later", colour: SKY, description: "", members: [], gone: [] },
];

function shown(bridge: ReturnType<typeof fakeBridge>, props: Partial<TagsPanelProps> = {}) {
  const given = { lit: [] as LitTag[], onLit: vi.fn(), onIsolate: vi.fn(), ...props };
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <TagsPanel {...given} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return given;
}

const row = (name: string) => screen.getByRole("listitem", { name });
const posted = (bridge: ReturnType<typeof fakeBridge>, path: string) =>
  bridge.sent.filter((each) => each.method === "POST" && each.url.pathname === path).map((each) => each.body);

test("a row per tag, with how many it is on and its description; a click lights it in a colour of its own, again turns it off", async () => {
  const bridge = tagsBridge(TAGS);
  const { onLit } = shown(bridge, { lit: [{ name: "baseline", colour: ORANGE }] });
  await waitFor(() => expect(screen.getAllByRole("listitem").map((each) => each.getAttribute("aria-label"))).toEqual(["baseline", "ablation", "later"]));
  expect(within(row("ablation")).getByText("2")).toBeTruthy();
  expect(within(row("baseline")).getByText("the reference")).toBeTruthy();
  expect(screen.getByRole("button", { name: "baseline" }).getAttribute("aria-pressed")).toBe("true");
  // ablation's own colour (orange) is baseline's: it takes the first free.
  fireEvent.click(screen.getByRole("button", { name: "ablation" }));
  expect(onLit).toHaveBeenLastCalledWith([{ name: "baseline", colour: ORANGE }, { name: "ablation", colour: LIME }]);
  fireEvent.click(screen.getByRole("button", { name: "baseline" }));
  expect(onLit).toHaveBeenLastCalledWith([]);
});

test("with four lit no other can be lit until one is turned off; none turns them all off", async () => {
  const bridge = tagsBridge(TAGS);
  const four = [LIME, VIOLET, ORANGE, SKY].map((colour, at) => ({ name: ["w", "x", "y", "z"][at]!, colour }));
  const { onLit } = shown(bridge, { lit: four });
  await screen.findByText("4 tags are lit: turn one off to light another.");
  fireEvent.click(screen.getByRole("button", { name: "later" }));
  expect(onLit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "None" }));
  expect(onLit).toHaveBeenLastCalledWith([]);
});

test("the pointer over a tag's row shows only that tag; off the rows, all the lit ones again", async () => {
  const bridge = tagsBridge(TAGS);
  const { onIsolate } = shown(bridge);
  await screen.findByRole("listitem", { name: "ablation" });
  fireEvent.mouseEnter(row("ablation"));
  expect(onIsolate).toHaveBeenLastCalledWith("ablation");
  fireEvent.mouseEnter(row("later"));
  expect(onIsolate).toHaveBeenLastCalledWith("later");
  fireEvent.mouseLeave(screen.getByRole("list", { name: "Tags" }));
  expect(onIsolate).toHaveBeenLastCalledWith(null);
});

test("a tag is renamed (staying lit), described, recoloured and deleted from its menu; a new one is made; a change undone and redone", async () => {
  const bridge = tagsBridge(TAGS);
  const { onLit } = shown(bridge, { lit: [{ name: "baseline", colour: ORANGE }] });
  await screen.findByRole("listitem", { name: "baseline" });
  const menu = async (tag: string, item: string) => {
    fireEvent.click(screen.getByRole("button", { name: `More for ${tag}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
  };

  await menu("baseline", "Rename");
  const name = screen.getByRole("textbox", { name: "Rename baseline" });
  fireEvent.change(name, { target: { value: "reference" } });
  fireEvent.keyDown(name, { key: "Enter" });
  await screen.findByRole("listitem", { name: "reference" });
  expect(posted(bridge, "/api/v1/tags/edit")).toEqual([{ name: "baseline", rename_to: "reference" }]);
  expect(onLit).toHaveBeenLastCalledWith([{ name: "reference", colour: ORANGE }]);

  await menu("later", "Describe");
  const description = screen.getByRole("textbox", { name: "Describe later" });
  fireEvent.change(description, { target: { value: "to try next" } });
  fireEvent.keyDown(description, { key: "Enter" });
  await waitFor(() => expect(within(row("later")).getByText("to try next")).toBeTruthy());

  await menu("later", "violet");
  await waitFor(() => expect(posted(bridge, "/api/v1/tags/edit").at(-1)).toEqual({ name: "later", colour: "violet" }));

  await menu("ablation", "Delete");
  await waitFor(() => expect(screen.queryByRole("listitem", { name: "ablation" })).toBeNull());

  const fresh = screen.getByRole("textbox", { name: "A new tag's name" });
  fireEvent.change(fresh, { target: { value: "best" } });
  fireEvent.keyDown(fresh, { key: "Enter" });
  await screen.findByRole("listitem", { name: "best" });
  expect((fresh as HTMLInputElement).value).toBe("");

  await waitFor(() => expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(false));
  expect(screen.getByRole("button", { name: "Redo" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Redo" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Redo" }));
  await waitFor(() => expect(posted(bridge, "/api/v1/tags/redo")).toHaveLength(1));
});

test("no tags: it says how to make one", async () => {
  shown(tagsBridge([]));
  await screen.findByText(/No tags yet/);
  expect(screen.getByRole("textbox", { name: "A new tag's name" })).toBeTruthy();
});

test("the Tags button says how many are lit and opens the panel below it; a choice in a tag's menu leaves the panel open", async () => {
  const bridge = tagsBridge(TAGS);
  // Portals as in the app (not `env="test"`): a tag's menu in a portal would be a press outside the panel, closing it.
  render(
    <MantineProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BridgeProvider bridge={{ client: bridgeClient("t", bridge.fetcher), token: "t", fetcher: bridge.fetcher }}>
          <TagsMenu lit={[{ name: "baseline", colour: ORANGE }, { name: "later", colour: SKY }]} onLit={vi.fn()} onIsolate={vi.fn()} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
  expect(screen.queryByRole("list", { name: "Tags" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tags (2 lit)" }));
  await screen.findByRole("listitem", { name: "later" });
  fireEvent.click(screen.getByRole("button", { name: "More for later" }));
  const violet = await screen.findByRole("menuitem", { name: "violet" });
  fireEvent.mouseDown(violet);
  fireEvent.click(violet);
  await waitFor(() => expect(posted(bridge, "/api/v1/tags/edit")).toEqual([{ name: "later", colour: "violet" }]));
  // Past a closing transition's end (150 ms).
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(screen.getByRole("list", { name: "Tags" })).toBeTruthy();
});
