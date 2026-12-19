/** The open page tabs, as pure state: which pages are open (each by its
 * address) and which one shows. Kept per browser (`localStorage`), like
 * the tool windows' layout; only addresses are kept, never what a page
 * holds. */

export interface PageTab {
  id: string;
  /** Its address: path, search and hash. */
  href: string;
}

export interface PageTabState {
  tabs: PageTab[];
  active: string;
}

/** Where a tab goes when every tab is closed. */
export const HOME = "/launches";

const KEY = "naavik.page-tabs.v1";

function nextId(tabs: PageTab[]): string {
  const used = tabs
    .map((tab) => Number(tab.id.replace(/^tab-/, "")))
    .filter(Number.isFinite);
  return `tab-${Math.max(0, ...used) + 1}`;
}

export function activeTab(state: PageTabState): PageTab {
  return state.tabs.find((tab) => tab.id === state.active) ?? state.tabs[0]!;
}

/** Shows `href` in a tab of its own: the one already showing it, or a new
 * one right of the active tab. */
export function opened(state: PageTabState, href: string): PageTabState {
  const open = state.tabs.find((tab) => tab.href === href);
  if (open) return { ...state, active: open.id };
  const tab = { id: nextId(state.tabs), href };
  const at = state.tabs.findIndex((item) => item.id === state.active) + 1;
  return {
    tabs: [...state.tabs.slice(0, at), tab, ...state.tabs.slice(at)],
    active: tab.id,
  };
}

function pathOf(href: string): string {
  return href.split(/[?#]/, 1)[0]!;
}

/** The tab already showing `href`: at that address, else (an address without
 * search or hash) at that page, whatever its search has become. */
function tabAt(state: PageTabState, href: string): PageTab | undefined {
  return (
    state.tabs.find((tab) => tab.href === href) ??
    (pathOf(href) === href
      ? state.tabs.find((tab) => pathOf(tab.href) === href)
      : undefined)
  );
}

/** A link to `href` followed from the active tab: whether its page shows in
 * that tab, or in one of its own (so that what the tab holds stays). In
 * that tab when only the search or hash differs. A page already open in
 * another tab shows that tab, wherever the link is (in the page too), so a
 * page is never open twice. Else in that tab when, the tab having no unsaved
 * changes, the link is in its page (`inPage`, as a browser follows one) or
 * its page is of the same kind. `kindOf` says a page's kind of view. */
export function followed(
  state: PageTabState,
  href: string,
  {
    kindOf,
    unsaved,
    inPage = false,
  }: { kindOf: (href: string) => string | undefined; unsaved: boolean; inPage?: boolean },
): PageTabState {
  const from = activeTab(state);
  if (pathOf(from.href) === pathOf(href)) return navigated(state, from.id, href);
  const open = tabAt(state, href);
  if (open) return activated(state, open.id);
  if (inPage && !unsaved) return navigated(state, from.id, href);
  return !unsaved && kindOf(from.href) === kindOf(href)
    ? navigated(state, from.id, href)
    : opened(state, href);
}

export function activated(state: PageTabState, id: string): PageTabState {
  return state.tabs.some((tab) => tab.id === id)
    ? { ...state, active: id }
    : state;
}

/** A tab moved to another page (its own link, or back and forward in it). */
export function navigated(
  state: PageTabState,
  id: string,
  href: string,
): PageTabState {
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.id === id && tab.href !== href ? { ...tab, href } : tab,
    ),
  };
}

/** Closes a tab; closing the active one shows its right neighbour (else
 * its left). The last tab closed leaves one at `HOME`. */
export function closed(state: PageTabState, id: string): PageTabState {
  const at = state.tabs.findIndex((tab) => tab.id === id);
  if (at < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return closedAll(state);
  if (state.active !== id) return { ...state, tabs };
  return { tabs, active: (tabs[at] ?? tabs[at - 1])!.id };
}

export function closedOthers(state: PageTabState, id: string): PageTabState {
  const kept = state.tabs.filter((tab) => tab.id === id);
  return kept.length ? { tabs: kept, active: id } : state;
}

export function closedAll(state: PageTabState): PageTabState {
  const tab = { id: nextId(state.tabs), href: HOME };
  return { tabs: [tab], active: tab.id };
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
    const tabs = Array.isArray(value?.tabs)
      ? value.tabs.filter(
          (tab): tab is PageTab =>
            typeof tab?.id === "string" && typeof tab?.href === "string",
        )
      : [];
    if (tabs.length)
      kept = {
        tabs,
        active: typeof value?.active === "string" ? value.active : tabs[0]!.id,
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
