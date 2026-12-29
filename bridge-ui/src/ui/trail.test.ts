/** A tab's trail: following links, going back, and the line folding what does not fit. */

import { describe, expect, it } from "vitest";

import { begun, closed, closedAll, closedOthers, navigated, opened, readTabs, reopened, saveTabs, trailOf } from "./pageTabs";
import { begunWith, LONGEST_TRAIL, readdressed, readTrail, type Trail, trailFrom, visited } from "./trail";
import { shownIn } from "./TrailLine";

const through = (...hrefs: string[]) => hrefs.slice(1).reduce<Trail>((trail, href) => visited(trail, href), trailFrom(hrefs[0]!));

describe("a trail", () => {
  it("grows to the right as links are followed", () => {
    expect(through("/", "/missions/m", "/launches/l")).toEqual({ pages: ["/", "/missions/m", "/launches/l"], at: 2 });
  });

  it("goes back to a page on it, those after it coming off", () => {
    const back = through("/", "/missions/m", "/launches/l", "/missions/m");
    expect(back).toEqual({ pages: ["/", "/missions/m"], at: 1 });
    expect(visited(back, "/launches/l")).toEqual({ pages: ["/", "/missions/m", "/launches/l"], at: 2 });
    expect(visited(back, "/sessions/s")).toEqual({ pages: ["/", "/missions/m", "/sessions/s"], at: 2 });
  });

  it("keeps each page as it was last shown, whatever its search, however its path is written", () => {
    const trail = through("/launches", "/launches?state=failed", "/missions/a%2Fb.yaml", "/missions/a/b.yaml#x");
    expect(trail).toEqual({ pages: ["/launches?state=failed", "/missions/a/b.yaml#x"], at: 1 });
  });

  it("puts what a page made in that page's place", () => {
    const trail = through("/sessions/s", "/missions/new?from=s");
    expect(visited(trail, "/missions/m", true)).toEqual({ pages: ["/sessions/s", "/missions/m"], at: 1 });
    expect(visited(trail, "/sessions/s", true)).toEqual({ pages: ["/sessions/s"], at: 0 });
  });

  it("follows its files moved: once each, at their new addresses, without those gone", () => {
    const to = (href: string) => (href.startsWith("/sessions/old") ? href.replace("old", "new") : href === "/launches/gone" ? null : href);
    expect(readdressed(through("/sessions/old?focus=a", "/launches/gone", "/missions/m"), to))
      .toEqual({ pages: ["/sessions/new?focus=a", "/missions/m"], at: 1 });
    // One already on it at the new address: the page is on it once.
    expect(readdressed(through("/", "/sessions/new", "/missions/m", "/sessions/old"), to)).toEqual({ pages: ["/", "/sessions/new"], at: 1 });
    // The page showing says itself that it is gone.
    expect(readdressed(through("/", "/launches/gone"), to)).toEqual({ pages: ["/", "/launches/gone"], at: 1 });
  });

  it("kept when later pages stayed on it is read without them", () => {
    expect(readTrail({ pages: ["/", "/missions/m", "/launches/l"], at: 1, begun: true }, "/missions/m"))
      .toEqual({ pages: ["/", "/missions/m"], at: 1, begun: true });
  });

  it("begins with what its first page belongs to, but for what is on it", () => {
    const trail = begunWith(through("/launches/l", "/missions/m"), ["/campaigns/c", "/missions/m"]);
    expect(trail).toEqual({ pages: ["/campaigns/c", "/launches/l", "/missions/m"], at: 2, begun: true });
  });

  it("forgets its oldest pages when long", () => {
    const trail = through(...Array.from({ length: LONGEST_TRAIL + 5 }, (_, index) => `/launches/${index}`));
    expect(trail.pages).toHaveLength(LONGEST_TRAIL);
    expect(trail.pages[trail.at]).toBe(`/launches/${LONGEST_TRAIL + 4}`);
    expect(trail.begun).toBe(true);
  });

  it("is read only when it is one, of that page", () => {
    const trail = through("/", "/launches");
    expect(readTrail(JSON.parse(JSON.stringify(trail)), "/launches")).toEqual(trail);
    for (const not of [undefined, null, "x", { pages: [] , at: 0 }, { pages: ["/", 3], at: 0 }, { pages: ["/"], at: 4 }, trail]) expect(readTrail(not, "/hosts")).toBeUndefined();
  });
});

describe("a tab's trail", () => {
  const start = readTabs("/", { getItem: () => null });
  const stored = () => {
    const store = new Map<string, string>();
    return { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
  };

  it("is kept in this browser with the tab", () => {
    const storage = stored();
    const state = begun(navigated(start, start.active, "/launches/l"), start.active, []);
    saveTabs(state, storage);
    expect(trailOf(readTabs("/launches/l", storage).tabs[0]!)).toEqual({ pages: ["/", "/launches/l"], at: 1, begun: true });
  });

  it("comes back with the tab when that is closed and opened again, where it was, also after a reload", () => {
    const storage = stored();
    const two = opened(navigated(start, start.active, "/launches/l"), "/hosts");
    saveTabs(closed(two, two.tabs[0]!.id), storage);
    const again = reopened(readTabs("/hosts", storage));
    expect(again.tabs.map((tab) => tab.href)).toEqual(["/launches/l", "/hosts"]);
    expect(again.active).toBe(again.tabs[0]!.id);
    expect(trailOf(again.tabs[0]!).pages).toEqual(["/", "/launches/l"]);
    expect(new Set(again.tabs.map((tab) => tab.id)).size).toBe(2);
    expect(reopened(again)).toBe(again);                                                    // none left
  });

  it("closed with others comes back one tab at a time, the last first", () => {
    const three = opened(opened(start, "/hosts"), "/operations");
    const alone = closedOthers(three, three.active);
    expect(reopened(alone).tabs.map((tab) => tab.href)).toEqual(["/operations", "/hosts"]);
    expect(reopened(reopened(alone)).tabs.map((tab) => tab.href)).toEqual(["/", "/operations", "/hosts"]);
    expect(reopened(closedAll(three)).tabs.map((tab) => tab.href)).toContain("/operations");
  });

  it("whose page is open in another tab meanwhile shows that one", () => {
    const two = opened(start, "/hosts");
    const there = opened(closed(two, two.active), "/hosts");
    const again = reopened(there);
    expect(again.tabs).toEqual(there.tabs);
    expect(again.closed).toBeUndefined();
  });
});

describe("the line", () => {
  const names = ["Home", "Campaign vit", "Mission sweep", "Launch 12-07 05:57", "Experiment lr/000"];
  it("shows every page that fits", () => {
    expect(shownIn(names, 4, 0)).toEqual([true, true, true, true, true]);
    expect(shownIn(names, 4, 2000)).toEqual([true, true, true, true, true]);
  });
  it("folds the middle first, keeping the page showing, the one before it and the first", () => {
    expect(shownIn(names, 4, 460)).toEqual([true, false, false, true, true]);
    expect(shownIn(names, 0, 260)).toEqual([true, true, false, false, false]);
    expect(shownIn(names, 4, 50)).toEqual([false, false, false, false, true]);              // always the one showing
  });
});
