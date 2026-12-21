/** Pinned tabs as state: a row of their own, first; a pinned tab holds its page; closing others or all leaves
 * them; kept in this browser and reopened pinned. */

import { expect, test } from "vitest";

import { activated, activeTab, closed, closedAll, closedOthers, followed, HOME, opened, type PageTabState, pinnedAs,
  readTabs, reopened, saveTabs } from "./pageTabs";

const hrefs = (state: PageTabState) => state.tabs.map((tab) => tab.href);
const pins = (state: PageTabState) => state.tabs.filter((tab) => tab.pinned).map((tab) => tab.href);
const idOf = (state: PageTabState, href: string) => state.tabs.find((tab) => tab.href === href)!.id;
const kindOf = (href: string) => href.split(/[/?#]/)[1];
const start = readTabs("/runs", { getItem: () => null });
const four = ["/hosts", "/operations", "/comparisons"].reduce(opened, start);

test("pinning puts a tab last in the pinned row, unpinning first among the others; one opened beside a pinned tab opens first among the others", () => {
  const one = pinnedAs(four, idOf(four, "/operations"), true);
  const two = pinnedAs(one, idOf(one, "/comparisons"), true);
  expect(hrefs(two)).toEqual(["/operations", "/comparisons", "/runs", "/hosts"]);
  expect(pins(two)).toEqual(["/operations", "/comparisons"]);
  const beside = opened(activated(two, idOf(two, "/operations")), "/annotations");
  expect(hrefs(beside)).toEqual(["/operations", "/comparisons", "/annotations", "/runs", "/hosts"]);
  expect(pins(beside)).toEqual(["/operations", "/comparisons"]);
  const unpinned = pinnedAs(two, idOf(two, "/operations"), false);
  expect(hrefs(unpinned)).toEqual(["/comparisons", "/operations", "/runs", "/hosts"]);
  expect(pins(unpinned)).toEqual(["/comparisons"]);
  expect(pinnedAs(two, idOf(two, "/operations"), true)).toBe(two);
});

test("a pinned tab holds its page: a link from it to another opens in a tab of its own; its page's search stays in it", () => {
  const pinned = pinnedAs(start, start.active, true);
  // Unpinned, a link in its page and one to a page of its kind move the tab.
  expect(hrefs(followed(start, "/runs/r1", { kindOf, unsaved: false }))).toEqual(["/runs/r1"]);
  expect(hrefs(followed(start, "/hosts", { kindOf, unsaved: false, inPage: true }))).toEqual(["/hosts"]);
  for (const [href, inPage] of [["/runs/r1", false], ["/hosts", true]] as const) {
    const next = followed(pinned, href, { kindOf, unsaved: false, inPage });
    expect(hrefs(next)).toEqual(["/runs", href]);
    expect([activeTab(next).href, pins(next)]).toEqual([href, ["/runs"]]);
  }
  expect(hrefs(followed(pinned, "/runs?q=1", { kindOf, unsaved: false, inPage: true }))).toEqual(["/runs?q=1"]);
});

test("closing the others or all leaves the pinned tabs, the pinned one showing kept showing", () => {
  const state = pinnedAs(four, idOf(four, "/hosts"), true);
  expect(hrefs(closedOthers(state, idOf(state, "/operations")))).toEqual(["/hosts", "/operations"]);
  const all = closedAll(state);
  expect([hrefs(all), activeTab(all).href]).toEqual([["/hosts"], "/hosts"]);
  const two = pinnedAs(state, idOf(state, "/comparisons"), true);
  expect(activeTab(two).href).toBe("/comparisons");
  expect(activeTab(closedAll(two)).href).toBe("/comparisons");
  expect(hrefs(closedAll(four))).toEqual([HOME]);
});

test("pins are kept in this browser; a pinned tab closed comes back pinned", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  const state = pinnedAs(four, idOf(four, "/operations"), true);
  saveTabs(state, storage);
  const read = readTabs("/hosts", storage);
  expect([hrefs(read), pins(read)]).toEqual([hrefs(state), ["/operations"]]);
  const gone = closed(state, idOf(state, "/operations"));
  expect(pins(gone)).toEqual([]);
  const back = reopened(gone);
  expect([hrefs(back), pins(back)]).toEqual([hrefs(state), ["/operations"]]);
});
