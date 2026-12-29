/** The open page tabs, as pure state: which pages are open (each by its
 * address), the trail each tab made, which are pinned, which one shows, and those closed last.
 * Kept per browser (`localStorage`), like the tool windows' layout; only
 * addresses are kept, never what a page holds. */

import { begunWith, readdressed as trailReaddressed, readTrail, type Trail, trailFrom, visited } from "./trail";

export interface PageTab {
  id: string;
  /** Its address: path, search and hash. */
  href: string;
  /** The pages it went through (`trailOf`); none: only the one it is at. */
  trail?: Trail;
  /** In the row of pinned tabs, first among the tabs, holding its page (`followed`); kept by "Close others" and
   * "Close all". */
  pinned?: boolean;
}

/** A tab closed, and where it was among the others. */
interface ClosedTab {
  tab: PageTab;
  at: number;
}

export interface PageTabState {
  tabs: PageTab[];
  active: string;
  /** The tabs closed last, the last one last (`reopened`); none: none was. */
  closed?: ClosedTab[];
}

/** How many closed tabs are remembered. */
const CLOSED_KEPT = 10;

/** Where a tab goes when every tab is closed. */
export const HOME = "/launches";

const KEY = "naavik.page-tabs.v1";

function nextId(tabs: PageTab[]): string {
  const used = tabs
    .map((tab) => Number(tab.id.replace(/^tab-/, "")))
    .filter(Number.isFinite);
  return `tab-${Math.max(0, ...used) + 1}`;
}

/** The pages a tab went through, and which of them it shows. */
export function trailOf(tab: PageTab): Trail {
  return tab.trail ?? trailFrom(tab.href);
}

/** `tab` at `trail`'s page showing: a trail of that page alone is not kept. */
function withTrail(tab: PageTab, trail: Trail): PageTab {
  const { trail: _, ...rest } = tab;
  const href = trail.pages[trail.at]!;
  return { ...rest, href, ...(trail.pages.length > 1 ? { trail } : {}) };
}

/** The tabs as their rows show them: the pinned ones first, each row in its own order. */
function inRows(tabs: PageTab[]): PageTab[] {
  return tabs.some((tab) => tab.pinned) ? [...tabs.filter((tab) => tab.pinned), ...tabs.filter((tab) => !tab.pinned)] : tabs;
}

/** A tab pinned (to the end of the pinned row) or unpinned (to the start of the other row). */
export function pinnedAs(state: PageTabState, id: string, pinned: boolean): PageTabState {
  const tab = state.tabs.find((each) => each.id === id);
  if (!tab || (tab.pinned ?? false) === pinned) return state;
  const { pinned: _, ...rest } = tab;
  const others = state.tabs.filter((each) => each.id !== id);
  const at = others.filter((each) => each.pinned).length;
  return { ...state, tabs: [...others.slice(0, at), pinned ? { ...rest, pinned: true } : rest, ...others.slice(at)] };
}

export function activeTab(state: PageTabState): PageTab {
  return state.tabs.find((tab) => tab.id === state.active) ?? state.tabs[0]!;
}

/** Shows `href` in a tab of its own, as asked for outright (Cmd or Ctrl held, the middle button): the one
 * already at that place (`samePlace`), or a new one right of the active tab (beside a pinned one: first of the
 * other row). So a page may be open twice, at two searches, when its second tab is asked for. */
export function opened(state: PageTabState, href: string): PageTabState {
  const open = state.tabs.find((tab) => tab.href === href) ?? state.tabs.find((tab) => samePlace(tab.href, href));
  if (open) return { ...state, active: open.id };
  const tab = { id: nextId(state.tabs), href };
  const at = state.tabs.findIndex((item) => item.id === state.active) + 1;
  return {
    tabs: inRows([...state.tabs.slice(0, at), tab, ...state.tabs.slice(at)]),
    active: tab.id,
  };
}

function pathOf(href: string): string {
  return href.split(/[?#]/, 1)[0]!;
}

/** Whether two addresses are one place, written differently (`a/b` and `a%2Fb`, parameters in another
 * order). */
export function samePlace(a: string, b: string): boolean {
  const read = (href: string) => {
    const url = new URL(href, "http://control.room");
    const parameters = [...url.searchParams.entries()].sort(([x], [y]) => x.localeCompare(y));
    return JSON.stringify([decodeURIComponent(url.pathname), parameters, decodeURIComponent(url.hash)]);
  };
  return read(a) === read(b);
}

/** The page an address is of: its path however it is written (`a/b` and `a%2Fb`), whatever its search and
 * hash. What a tab is named by: two addresses of one page have the same title. */
export function pageOf(href: string): string {
  const path = pathOf(href);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Whether an address says more than its page: a search or a hash, which a tab shown for it goes to. */
export function saysWhere(href: string): boolean {
  return pathOf(href) !== href;
}

/** The tab already showing the page of `href` (`pageOf`): the one at that very place first, else one at that
 * page, whatever its search has become. A tab with unsaved changes (`unsaved`: their ids) is only at its own
 * place: what it holds is of that search, and is not taken to another. */
export function tabAt(state: PageTabState, href: string, unsaved: ReadonlySet<string> = new Set()): PageTab | undefined {
  return (
    state.tabs.find((tab) => tab.href === href) ??
    state.tabs.find((tab) => samePlace(tab.href, href)) ??
    state.tabs.find((tab) => pageOf(tab.href) === pageOf(href) && !unsaved.has(tab.id))
  );
}

/** Shows the page at `href` where no tab is followed from (a dot of Home's graph): the tab already showing that
 * page (`tabAt`), else a tab of its own (`opened`). */
export function shown(state: PageTabState, href: string, unsaved: ReadonlySet<string> = new Set()): PageTabState {
  const open = tabAt(state, href, unsaved);
  return open ? activated(state, open.id) : opened(state, href);
}

/** A link to `href` followed from the active tab: whether its page shows in
 * that tab, or in one of its own (so that what the tab holds stays). In
 * that tab when only the search or hash differs. A page already open in
 * another tab shows that tab, wherever the link is (in the page too) and
 * whatever search either has (`tabAt`; `unsavedTabs`: the tabs with unsaved
 * changes), so a page is never open twice. Else in that tab when, the tab having no unsaved
 * changes and not pinned (a pinned tab holds its page), the link is in its page (`inPage`, as a browser follows
 * one) or its page is of the same kind. `kindOf` says a page's kind of view. */
export function followed(
  state: PageTabState,
  href: string,
  {
    kindOf,
    unsaved,
    inPage = false,
    unsavedTabs,
  }: { kindOf: (href: string) => string | undefined; unsaved: boolean; inPage?: boolean; unsavedTabs?: ReadonlySet<string> },
): PageTabState {
  const from = activeTab(state);
  if (pageOf(from.href) === pageOf(href)) return navigated(state, from.id, href);
  const open = tabAt(state, href, unsavedTabs);
  if (open) return activated(state, open.id);
  const holds = unsaved || (from.pinned ?? false);
  if (inPage && !holds) return navigated(state, from.id, href);
  return !holds && kindOf(from.href) === kindOf(href)
    ? navigated(state, from.id, href)
    : opened(state, href);
}

export function activated(state: PageTabState, id: string): PageTabState {
  return state.tabs.some((tab) => tab.id === id)
    ? { ...state, active: id }
    : state;
}

/** A tab moved to another page (its own link, or back and forward in it), and its trail with it. `replaces`: the
 * page took the place of the one showing (`visited`). */
export function navigated(
  state: PageTabState,
  id: string,
  href: string,
  replaces = false,
): PageTabState {
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.id === id && tab.href !== href
        ? withTrail(tab, visited(trailOf(tab), href, replaces))
        : tab,
    ),
  };
}

/** A tab's trail begun with what its first page belongs to (`above`, the furthest up first). */
export function begun(
  state: PageTabState,
  id: string,
  above: string[],
): PageTabState {
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.id === id ? withTrail(tab, begunWith(trailOf(tab), above)) : tab,
    ),
  };
}

/** The tabs with every page at the address `to` gives it, in the open tabs' trails and in those of the tabs closed
 * last: what files moved, renamed or deleted (null: gone) leave of them. A page gone goes off the trails, but where a
 * tab shows it (it says so itself); a tab with unsaved changes (`unsaved`: their ids) stays at its page. */
export function readdressed(state: PageTabState, to: (href: string) => string | null, unsaved: ReadonlySet<string> = new Set()): PageTabState {
  const moved = (tab: PageTab, held = false): PageTab => {
    const trail = trailReaddressed(trailOf(tab), held ? (href) => (href === tab.href ? href : to(href)) : to);
    return withTrail(tab, trail);
  };
  return {
    ...state,
    tabs: state.tabs.map((tab) => moved(tab, unsaved.has(tab.id))),
    ...(state.closed ? { closed: state.closed.map((each) => ({ ...each, tab: moved(each.tab) })) } : {}),
  };
}

/** `next`, remembering the tabs of `state` it closed. */
function remembering(state: PageTabState, next: PageTabState): PageTabState {
  const left = new Set(next.tabs.map((tab) => tab.id));
  const gone = state.tabs.flatMap((tab, at) =>
    left.has(tab.id) ? [] : [{ tab, at }],
  );
  return { ...next, closed: [...(state.closed ?? []), ...gone].slice(-CLOSED_KEPT) };
}

/** The tab closed last open again, where it was and with its trail, and shown; its page open in another tab
 * meanwhile: that tab shows (a page is never open twice). */
export function reopened(state: PageTabState): PageTabState {
  const last = state.closed?.at(-1);
  if (!last) return state;
  const { closed: _, ...open } = state;
  const rest = state.closed!.slice(0, -1);
  const left = rest.length ? { ...open, closed: rest } : open;
  const there = tabAt(state, last.tab.href);
  if (there) return { ...left, active: there.id };
  const tab = { ...last.tab, id: nextId(state.tabs) };
  return { ...left, tabs: inRows([...state.tabs.slice(0, last.at), tab, ...state.tabs.slice(last.at)]), active: tab.id };
}

/** Closes a tab; closing the active one shows its right neighbour (else
 * its left). The last tab closed leaves one at `HOME`. */
export function closed(state: PageTabState, id: string): PageTabState {
  const at = state.tabs.findIndex((tab) => tab.id === id);
  if (at < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return closedAll(state);
  return remembering(state, {
    tabs,
    active: state.active === id ? (tabs[at] ?? tabs[at - 1])!.id : state.active,
  });
}

/** Every tab closed but `id` and the pinned ones. */
export function closedOthers(state: PageTabState, id: string): PageTabState {
  if (!state.tabs.some((tab) => tab.id === id)) return state;
  return remembering(state, { tabs: state.tabs.filter((tab) => tab.id === id || tab.pinned), active: id });
}

/** Every tab closed but the pinned ones, the one showing among them still showing (else the first); none pinned:
 * one tab left, at `HOME`. */
export function closedAll(state: PageTabState): PageTabState {
  const pinned = state.tabs.filter((tab) => tab.pinned);
  if (pinned.length) return remembering(state, { tabs: pinned, active: pinned.some((tab) => tab.id === state.active) ? state.active : pinned[0]!.id });
  const tab = { id: nextId(state.tabs), href: HOME };
  return remembering(state, { tabs: [tab], active: tab.id });
}

/** A tab as kept, read; undefined when it is not one. */
function readTab(value: unknown): PageTab | undefined {
  const { id, href, trail, pinned } = (value ?? {}) as Partial<PageTab>;
  if (typeof id !== "string" || typeof href !== "string") return undefined;
  const read = readTrail(trail, href);
  return { id, href, ...(read ? { trail: read } : {}), ...(pinned === true ? { pinned: true } : {}) };
}

/** The tabs kept in this browser, with `href` (the address the control
 * room was opened at) shown: in the tab already at it, or a new one. */
export function readTabs(
  href: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): PageTabState {
  let kept: PageTabState | undefined;
  try {
    const value = JSON.parse(
      storage.getItem(KEY) ?? "null",
    ) as Partial<PageTabState> | null;
    const tabs = inRows(Array.isArray(value?.tabs)
      ? value.tabs.flatMap((tab) => readTab(tab) ?? [])
      : []);
    const gone = Array.isArray(value?.closed)
      ? value.closed.flatMap((each) => {
          const tab = readTab(each?.tab);
          return tab && Number.isInteger(each.at) ? [{ tab, at: each.at }] : [];
        })
      : [];
    if (tabs.length)
      kept = {
        tabs,
        active: typeof value?.active === "string" ? value.active : tabs[0]!.id,
        ...(gone.length ? { closed: gone } : {}),
      };
  } catch {
    kept = undefined;
  }
  if (!kept) return { tabs: [{ id: "tab-1", href }], active: "tab-1" };
  return opened(activated(kept, kept.active), href);
}

export function saveTabs(
  state: PageTabState,
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  storage.setItem(KEY, JSON.stringify(state));
}
