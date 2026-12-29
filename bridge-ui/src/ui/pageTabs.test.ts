/** The open page tabs as state: opening (or showing the tab already at a
 * page), closing, and keeping them in this browser. */

import { describe, expect, it } from "vitest";

import { activated, activeTab, closed, closedAll, closedOthers, followed, HOME, navigated, opened, type PageTabState, readTabs, saveTabs } from "./pageTabs";

const hrefs = (state: PageTabState) => state.tabs.map((tab) => tab.href);
const start = readTabs("/runs", { getItem: () => null });

describe("page tabs", () => {
  it("opens a page right of the tab showing, or shows the tab already at it", () => {
    const two = opened(start, "/hosts");
    expect(hrefs(two)).toEqual(["/runs", "/hosts"]);
    expect(activeTab(two).href).toBe("/hosts");
    const three = opened(activated(two, two.tabs[0]!.id), "/operations");
    expect(hrefs(three)).toEqual(["/runs", "/operations", "/hosts"]);
    const again = opened(three, "/hosts");
    expect(hrefs(again)).toEqual(hrefs(three));
    expect(activeTab(again).href).toBe("/hosts");
    expect(new Set(again.tabs.map((tab) => tab.id)).size).toBe(3);
  });

  it("follows a tab to another page", () => {
    const moved = navigated(start, start.active, "/runs/r1");
    expect(hrefs(moved)).toEqual(["/runs/r1"]);
    expect(navigated(start, "nope", "/x")).toEqual(start);
  });

  it("closes a tab, showing its right neighbour, else its left; the last leaves one at home", () => {
    const three = opened(opened(start, "/hosts"), "/operations");
    const [a, b, c] = three.tabs.map((tab) => tab.id);
    expect(activeTab(closed(activated(three, b!), b!)).id).toBe(c);
    expect(activeTab(closed(three, c!)).id).toBe(b);
    expect(activeTab(closed(three, a!)).id).toBe(c);
    expect(closed(three, "nope")).toBe(three);
    const last = closed(start, start.active);
    expect(hrefs(last)).toEqual([HOME]);
    expect(last.tabs[0]!.id).not.toBe(start.active);
  });

  it("closes the others, or all of them", () => {
    const three = opened(opened(start, "/hosts"), "/operations");
    expect(hrefs(closedOthers(three, three.tabs[1]!.id))).toEqual(["/hosts"]);
    expect(closedOthers(three, "nope")).toBe(three);
    expect(hrefs(closedAll(three))).toEqual([HOME]);
  });

  it("is kept in this browser, the address it was opened at shown", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
    const kept = opened(start, "/hosts");
    saveTabs(kept, storage);
    expect(readTabs("/hosts", storage)).toEqual(kept);
    const back = readTabs("/runs", storage);
    expect(hrefs(back)).toEqual(["/runs", "/hosts"]);
    expect(activeTab(back).href).toBe("/runs");
    expect(hrefs(readTabs("/launches/m", storage))).toEqual(["/runs", "/hosts", "/launches/m"]);
  });

  it("starts afresh from what it cannot read", () => {
    for (const text of ["{", "null", '{"tabs":[{"id":1}]}', '{"tabs":"x"}']) {
      expect(readTabs("/runs", { getItem: () => text })).toEqual({ tabs: [{ id: "tab-1", href: "/runs" }], active: "tab-1" });
    }
  });
});

describe("a link followed", () => {
  const kindOf = (href: string) => href.split("/")[1]!.split(/[?#]/)[0];
  const at = (...hrefs: string[]) => ({ tabs: hrefs.map((href, index) => ({ id: `tab-${index + 1}`, href })), active: "tab-1" });
  const after = (state: ReturnType<typeof at>, href: string, unsaved = false, inPage = false) => {
    const next = followed(state, href, { kindOf, unsaved, inPage });
    return { hrefs: next.tabs.map((tab) => tab.href), shows: next.tabs.find((tab) => tab.id === next.active)!.href };
  };

  it("to another kind of page opens a tab right of the one showing", () => {
    expect(after(at("/sessions/a", "/runs"), "/campaigns/x")).toEqual({ hrefs: ["/sessions/a", "/campaigns/x", "/runs"], shows: "/campaigns/x" });
  });

  it("to the same kind stays in the tab, unless it has unsaved changes", () => {
    expect(after(at("/launches/a"), "/launches/b").hrefs).toEqual(["/launches/b"]);
    expect(after(at("/launches/a"), "/launches/b", true)).toEqual({ hrefs: ["/launches/a", "/launches/b"], shows: "/launches/b" });
  });

  it("in the page showing stays in its tab, whatever the kind, unless it has unsaved changes", () => {
    expect(after(at("/campaigns/x", "/runs"), "/missions/m", false, true)).toEqual({ hrefs: ["/missions/m", "/runs"], shows: "/missions/m" });
    expect(after(at("/campaigns/x"), "/missions/m", true, true)).toEqual({ hrefs: ["/campaigns/x", "/missions/m"], shows: "/missions/m" });
  });

  it("from outside the page to a page already open shows its tab", () => {
    expect(after(at("/sessions/a", "/campaigns/x"), "/campaigns/x")).toEqual({ hrefs: ["/sessions/a", "/campaigns/x"], shows: "/campaigns/x" });
  });

  it("in the page to a page already open in another tab shows that tab, the page left as it was", () => {
    expect(after(at("/campaigns/x", "/sessions/a"), "/sessions/a", false, true)).toEqual({ hrefs: ["/campaigns/x", "/sessions/a"], shows: "/sessions/a" });
  });

  it("without a search shows the page's tab, whatever its search has become", () => {
    expect(after(at("/sessions/a", "/launches?x=1"), "/launches")).toEqual({ hrefs: ["/sessions/a", "/launches?x=1"], shows: "/launches?x=1" });
  });

  it("that changes only the search or hash stays in the tab, unsaved or not", () => {
    expect(after(at("/launches?x=1"), "/launches?x=2", true).hrefs).toEqual(["/launches?x=2"]);
  });
});
