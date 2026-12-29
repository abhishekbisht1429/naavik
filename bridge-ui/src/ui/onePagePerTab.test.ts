/** A page is open in one tab, wherever it is opened from: a page is its path, however the address is written and
 * whatever search the link or the tab has (two addresses of one page name their tabs the same). */

import { describe, expect, it } from "vitest";

import { followed, opened, pageOf, type PageTabState, saysWhere, shown } from "./pageTabs";

const kindOf = (href: string) => href.split("/")[1]!.split(/[?#]/)[0];
const at = (...hrefs: string[]): PageTabState => ({ tabs: hrefs.map((href, index) => ({ id: `tab-${index + 1}`, href })), active: "tab-1" });
const seen = (next: PageTabState) => ({ hrefs: next.tabs.map((tab) => tab.href), shows: next.tabs.find((tab) => tab.id === next.active)!.id });
const after = (state: PageTabState, href: string, more: { inPage?: boolean; unsavedTabs?: ReadonlySet<string> } = {}) =>
  seen(followed(state, href, { kindOf, unsaved: false, ...more }));

describe("a page already open in a tab", () => {
  it("is shown by a link to it with another search, from the top bar or from a page", () => {
    const open = at("/sessions/a", "/missions/m.yaml?launch=l1");
    for (const inPage of [false, true]) {
      expect(after(open, "/missions/m.yaml?edit=true", { inPage })).toEqual({ hrefs: ["/sessions/a", "/missions/m.yaml?launch=l1"], shows: "tab-2" });
      expect(after(open, "/missions/m.yaml", { inPage })).toEqual({ hrefs: ["/sessions/a", "/missions/m.yaml?launch=l1"], shows: "tab-2" });
    }
    // A link with a search, to a tab at the page with none.
    expect(after(at("/hosts", "/campaigns/vit"), "/campaigns/vit?tab=shared").shows).toBe("tab-2");
  });

  it("is shown by a link that writes its address another way", () => {
    const open = at("/hosts", "/sessions/configs/a.yaml");
    expect(after(open, "/sessions/configs%2Fa.yaml")).toEqual({ hrefs: ["/hosts", "/sessions/configs/a.yaml"], shows: "tab-2" });
    expect(pageOf("/sessions/configs%2Fa.yaml?x=1#top")).toBe(pageOf("/sessions/configs/a.yaml"));
  });

  it("is shown when it is opened from Home's graph, and not opened again", () => {
    const open = at("/", "/launches/l1?tab=runs");
    expect(seen(shown(open, "/launches/l1"))).toEqual({ hrefs: ["/", "/launches/l1?tab=runs"], shows: "tab-2" });
    // Another page: a tab of its own, which shows.
    const other = shown(open, "/launches/l2");
    expect(other.tabs.map((tab) => tab.href)).toEqual(["/", "/launches/l2", "/launches/l1?tab=runs"]);
    expect(other.tabs.find((tab) => tab.id === other.active)!.href).toBe("/launches/l2");
  });

  it("holding unsaved changes is left at its own search: a link to another search opens beside it", () => {
    const open = at("/hosts", "/missions/new?from=a.yaml");
    const unsavedTabs = new Set(["tab-2"]);
    expect(after(open, "/missions/new?from=b.yaml", { unsavedTabs }).hrefs).toEqual(["/hosts", "/missions/new?from=b.yaml", "/missions/new?from=a.yaml"]);
    // Its own place is still it.
    expect(after(open, "/missions/new?from=a.yaml", { unsavedTabs })).toEqual({ hrefs: ["/hosts", "/missions/new?from=a.yaml"], shows: "tab-2" });
  });

  it("gets a second tab only when one is asked for outright, at another search", () => {
    const open = at("/hosts", "/launches/l1/analysis/results?file=a.yaml");
    expect(opened(open, "/launches/l1/analysis/results?file=b.yaml").tabs).toHaveLength(3);
    expect(seen(opened(open, "/launches/l1/analysis/results?file=a.yaml"))).toEqual({ hrefs: open.tabs.map((tab) => tab.href), shows: "tab-2" });
    expect(seen(opened(open, "/launches/l1/analysis/results?file=a%2Eyaml")).shows).toBe("tab-2");      // written another way
  });

  it("is taken to a link's search only where the link says one", () => {
    expect([saysWhere("/campaigns/vit?tab=shared"), saysWhere("/campaigns/vit#top"), saysWhere("/campaigns/vit")]).toEqual([true, true, false]);
  });
});
