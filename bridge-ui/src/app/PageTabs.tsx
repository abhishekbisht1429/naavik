/** The main area's page tabs. A link to a page already open in a tab shows
 * that tab, wherever the link is and whatever search the link or the tab has
 * (a page is its path: what its tab is named by), so a page is never open
 * twice; the tab goes to the link's search where the link says one. Else a link
 * in the page showing opens in its tab, as a browser follows one; a link
 * from the top bar or a tool window to another kind of page opens it in a
 * tab of its own (one to a page of the same kind opens in the tab showing). A tab
 * with unsaved changes is left as it is: the link opens in a tab of its own
 * (`followed`). With Cmd or Ctrl held, or with the middle button, always in a
 * tab of its own.
 *
 * Each tab is a router of its own on the control room's routes (its own
 * history: back and forward move in it), kept while hidden (React's
 * `Activity`), so a tab left keeps its unsaved changes, its scroll and its
 * canvas; a hidden tab's polling pauses. The address bar is the tab
 * showing; the open tabs are kept per browser (`pageTabs`), with the trail
 * of pages each went through (`TabTrail`, the line under them) and the tabs
 * closed last, which open again. A file renamed or moved is at its new address in all of them, and one deleted off
 * the trails (`useRelocations`). A tab pinned goes to the row of pinned tabs, above the others, and holds its
 * page: a link from it to another opens in a tab of its own. Over the page, at its corner, is the map of
 * where it is (`PageMap`); not over Home, which is that map. */

import { ActionIcon, Box, Menu, Text } from "@mantine/core";
import { IconArrowBackUp, IconPinned } from "@tabler/icons-react";
import {
  type AnyRouter,
  createMemoryHistory,
  createRouter,
  RouterProvider,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import {
  Activity,
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useDomain, useRelocations } from "../api/hooks";
import type { Relocation } from "../api/relocations";
import { PageMap } from "../features/home/PageMap";
import { NOT_READ, placesIn } from "../features/home/places";
import type { NodePage } from "../features/home/pages";
import {
  activated,
  activeTab,
  begun,
  closed,
  closedAll,
  closedOthers,
  followed,
  navigated,
  opened,
  type PageTab,
  pinnedAs,
  type PageTabState,
  readdressed,
  readTabs,
  reopened,
  samePlace,
  saveTabs,
  saysWhere,
  shown,
  tabAt,
  trailOf,
} from "../ui/pageTabs";
import { OpenInTabContext } from "../ui/openInTab";
import { type StripTab, TabStrip } from "../ui/TabStrip";
import { type TrailBack, TrailBackContext } from "../ui/trailBack";
import { LeaveDialog, UnsavedContext, useAskBeforeUnload } from "../ui/unsaved";
import { kindOf, pageData, relocated, titleOf } from "./pageData";
import { nameOf, TabTrail } from "./TabTrail";

/** Whether the routes are drawn in a tab (the page alone) or not (the
 * control room's frame, with the tabs in it). */
export const InPageTab = createContext(false);

/** Whether a click on a link only follows it. */
function follows(event: MouseEvent): boolean {
  return (
    event.type === "click" &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/** Whether a click on a link asks for a tab of its own. */
function wantsTab(event: MouseEvent): boolean {
  return event.type === "click"
    ? event.button === 0 && (event.metaKey || event.ctrlKey)
    : event.button === 1;
}

const without = (set: ReadonlySet<string>, id: string) => {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
};

// One place written differently (`samePlace`): the address bar's change to it is a replace, not a step back would undo.
export { samePlace };

export function PageTabs() {
  const outer = useRouter();
  const href = useLocation({ select: (location) => location.href });
  const [state, setState] = useState<PageTabState>(() => readTabs(href));
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const [closing, setClosing] = useState<string | null>(null);
  const current = useRef(state);
  current.current = state;
  const unsavedNow = useRef(unsaved);
  unsavedNow.current = unsaved;
  // The tabs as they would be after a link to `href` is followed.
  const follow = useCallback(
    (href: string, inPage = false) => {
      const now = current.current;
      return followed(now, href, {
        kindOf: (page) => kindOf(outer, page),
        unsaved: unsavedNow.current.has(activeTab(now).id),
        inPage,
        unsavedTabs: unsavedNow.current,
      });
    },
    [outer],
  );

  /** The tabs whose own history moved since the address bar last followed it, and whether by a step (else its
   * page's address was replaced where it was). */
  const tabStepped = useRef(new Map<string, boolean>());
  /** What files moved and what was deleted since the control room was opened, in order. */
  const moves = useRef<Relocation[]>([]);
  /** Each step of the browser's history, by its key: the tab it was in, which back returns to, and how many of
   * `moves` were before it (the later ones changed its page's address). */
  const steps = useRef(new Map<string, { tab: string; moves: number }>());
  const stepAt = useCallback(() => steps.current.get(outer.history.location.state.__TSR_key ?? ""), [outer]);
  const stepIn = useCallback((tab: string) =>
    void steps.current.set(outer.history.location.state.__TSR_key ?? "", { tab, moves: moves.current.length }), [outer]);

  // Each tab's router, made when it is first shown; `key`: which one, as a tab's may be made anew.
  const made = useRef(0);
  const routers = useRef(
    new Map<
      string,
      { key: number; router: AnyRouter; stop: () => void; mark: (unsaved: boolean) => void }
    >(),
  );
  const tabOf = useCallback(
    (tab: PageTab) => {
      let own = routers.current.get(tab.id);
      if (!own) {
        const history = createMemoryHistory({ initialEntries: [tab.href] });
        const router = createRouter({
          routeTree: outer.routeTree,
          history,
        }) as AnyRouter;
        let page = history.location.pathname;
        const stop = history.subscribe(({ action }) => {
          // Another page: what the last one had unsaved is gone with it.
          if (history.location.pathname !== page)
            setUnsaved((set) => without(set, tab.id));
          page = history.location.pathname;
          const { href } = history.location;
          if (outer.history.location.href === href) tabStepped.current.delete(tab.id);
          else if (action.type !== "REPLACE") tabStepped.current.set(tab.id, true);
          else if (!tabStepped.current.has(tab.id)) tabStepped.current.set(tab.id, false);
          setState((now) => navigated(now, tab.id, href, action.type === "REPLACE"));
        });
        const mark = (flag: boolean) =>
          setUnsaved((set) =>
            flag
              ? set.has(tab.id)
                ? set
                : new Set(set).add(tab.id)
              : without(set, tab.id),
          );
        own = { key: ++made.current, router, stop, mark };
        routers.current.set(tab.id, own);
      }
      return own;
    },
    [outer],
  );

  /** Takes a tab's own router to `href`; one hidden until now loads it here (its page does not follow its router until
   * it is shown). */
  const take = useCallback((tab: PageTab, href: string): Promise<void> => {
    const { router } = tabOf(tab);
    const hidden = tab.id !== current.current.active;
    const taken = router.navigate({ href, ignoreBlocker: hidden });
    return hidden ? router.load() : taken;
  }, [tabOf]);

  // The tabs become `next`, a link to `href` followed. The tab then showing, where it was already at that page at
  // another search and the link says one, goes to the link's.
  const show = useCallback(
    (next: PageTabState, href: string) => {
      const tab = activeTab(next);
      const arrives = tab.id !== current.current.active && saysWhere(href) && !samePlace(tab.href, href);
      // At once: shown where it was first, the browser's history would have the page twice.
      setState(arrives ? navigated(next, tab.id, href) : next);
      if (arrives) void take(tab, href);
    },
    [take],
  );

  // Closed tabs' routers stop; the tabs are kept in this browser.
  useEffect(() => {
    const open = new Set(state.tabs.map((tab) => tab.id));
    for (const [id, made] of routers.current) {
      if (!open.has(id)) {
        made.stop();
        routers.current.delete(id);
      }
    }
    saveTabs(state);
  }, [state]);

  // The address bar is the tab showing. (The tabs' own changes of it are
  // marked: they are not followed, below.)
  const active = activeTab(state);

  // Whether the page showing is scrolled down: the trail above it has a shadow then.
  const [scrolled, setScrolled] = useState(false);
  const boxes = useRef(new Map<string, HTMLElement>());
  useEffect(() => setScrolled((boxes.current.get(state.active)?.scrollTop ?? 0) > 0), [state.active]);
  // Where each tab's "Back to …" goes: the page before its own on its trail, named as the trail names it (the graph as
  // the trail last read it, not read here).
  const trailGraph = useDomain("/api/v1/graphs/file-and-launch", {}, { enabled: false });
  const backs = useMemo(() => {
    const places = trailGraph.data?.nodes ? placesIn(trailGraph.data) : NOT_READ;
    return new Map(state.tabs.map((tab): [string, TrailBack | null] => {
      const { pages, at } = trailOf(tab);
      const href = pages[at - 1];
      const name = (page: string) => nameOf(outer, page, places);
      return [tab.id, href === undefined ? null : { href, name: name(href), nameOf: name }];
    }));
  }, [state.tabs, trailGraph.data, outer]);
  // A tab's page replaced in its own history (its address normalized as it opens, a form giving way to what it
  // made) replaces the address too, so back goes where the page was opened from; anything else is a step.
  const ownChange = useRef(false);
  useEffect(() => {
    const { href } = outer.history.location;
    if (href !== active.href) {
      const replaced = tabStepped.current.get(active.id) === false && stepAt()?.tab === active.id;
      ownChange.current = true;
      if (replaced || samePlace(href, active.href)) outer.history.replace(active.href);
      else outer.history.push(active.href);
      ownChange.current = false;
    }
    tabStepped.current.delete(active.id);
    stepIn(active.id);
  }, [outer, stepAt, stepIn, active.id, active.href]);

  // Files moved, renamed or deleted: every tab, trail and closed tab is at their new addresses, or without them.
  useRelocations(useCallback((relocation: Relocation) => {
    moves.current.push(relocation);
    const to = (href: string) => relocated(outer, href, relocation);
    setState((now) => readdressed(now, to, unsavedNow.current));
    for (const [id, { router, stop }] of routers.current) {
      const { href } = router.history.location;
      const now = to(href) ?? href;
      if (now === href || unsavedNow.current.has(id)) continue;
      if (id === current.current.active) void router.navigate({ href: now, replace: true });
      else {
        // A hidden page is not drawn again until it is shown, and would be the old one first: it is made anew.
        stop();
        routers.current.delete(id);
      }
    }
  }, [outer]));

  // An address from outside the tabs: the tab already at it shows. Else a
  // page followed (a tool window made it) is as a link to it; back and
  // forward go to the tab the step was in (closed since: the one at that page, else the one showing), at the page's
  // address now.
  useEffect(
    () =>
      outer.history.subscribe(({ location, action }) => {
        if (ownChange.current) return;
        const stepped = action.type !== "PUSH" && action.type !== "REPLACE";
        const step = stepAt();
        const href = stepped
          ? moves.current.slice(step?.moves).reduce((at, relocation) => relocated(outer, at, relocation) ?? at, location.href)
          : location.href;
        const state = current.current;
        const now = activeTab(state);
        const go = (tab: PageTab) => {
          const { router } = tabOf(tab);
          void take(tab, href).then(() => {
            // Not left (its unsaved changes kept): the address bar says so again.
            const there = router.history.location.href;
            if (there !== href && activeTab(current.current).id === tab.id) {
              ownChange.current = true;
              outer.history.replace(there);
              ownChange.current = false;
              stepIn(tab.id);
            }
          });
        };
        if (href !== location.href) {
          ownChange.current = true;
          outer.history.replace(href);
          ownChange.current = false;
        }
        if (stepped) {
          const tab = state.tabs.find((each) => each.id === step?.tab) ?? tabAt(state, href, unsavedNow.current) ?? now;
          stepIn(tab.id);
          if (tab.id !== now.id && unsavedNow.current.has(tab.id)) {
            // Another tab with unsaved changes shows them, not left for the step's page: the address bar says its own.
            tabStepped.current.set(tab.id, false);
            setState(activated(state, tab.id));
          } else if (tab.href !== href) {
            if (tab.id !== now.id) setState(navigated(activated(state, tab.id), tab.id, href));
            go(tab);
          } else setState(activated(state, tab.id));
          return;
        }
        if (href === now.href) return;
        const next = action.type === "PUSH" ? follow(href) : state;
        if (next.active !== now.id) show(next, href);
        else go(now);
      }),
    [outer, stepAt, stepIn, tabOf, take, follow, show],
  );

  // A click on a link of the control room: where its page shows. One that
  // shows in the tab showing is left to the link.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const inOwnTab = wantsTab(event);
      if (!inOwnTab && !follows(event)) return;
      const link = (event.target as Element | null)?.closest?.(
        "a[href]",
      ) as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.hasAttribute("download"))
        return;
      // A link that shows its page where it is, in a panel or a dialog (`opensHere`).
      if (!inOwnTab && link.hasAttribute("data-opens-here")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      const to = `${url.pathname}${url.search}${url.hash}`;
      const now = current.current;
      // Not a page of the control room (a file the bridge serves, say).
      if (kindOf(outer, to) === undefined) return;
      const next = inOwnTab ? opened(now, to) : follow(to, link.closest("[data-page-content]") !== null);
      if (!inOwnTab && next.active === now.active) return;
      event.preventDefault();
      event.stopPropagation();
      show(next, to);
    };
    window.addEventListener("click", onClick, true);
    window.addEventListener("auxclick", onClick, true);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("auxclick", onClick, true);
    };
  }, [outer, follow, show]);

  // Closing or reloading the control room with unsaved changes asks first.
  useAskBeforeUnload(unsaved.size > 0);

  const close = (id: string) =>
    unsaved.has(id) ? setClosing(id) : setState((state) => closed(state, id));
  const reopen = () => setState(reopened);

  // Where the showing page is on the map: its dot, else the last before it that has one.
  const dots = useMemo(() => {
    const { pages, at } = trailOf(active);
    const of = (hrefs: string[]) => hrefs.flatMap((href) => { const { data, match } = pageData(outer, href); return data?.dot?.(match) ?? []; });
    return { at: of(pages.slice(0, at + 1).reverse()), visited: of(pages) };
  }, [outer, active]);
  /** Whether the map is over a tab's page, which then ends clear of its button. */
  const hasMap = (tab: PageTab) => kindOf(outer, tab.href) !== "home";
  const openFromMap = (page: NodePage, apart: boolean) => {
    const { href } = outer.buildLocation(page as never);
    const next = apart ? opened(state, href) : follow(href, true);
    if (next.active !== state.active) show(next, href);
    else void tabOf(active).router.navigate({ href });
  };
  // A page opened from Home's graph: the tab already showing it, else one of its own.
  const openInTab = useCallback((href: string) => show(shown(current.current, href, unsavedNow.current), href), [show]);
  const last = state.closed?.at(-1);
  const reopens = last && `Reopen ${titleOf(outer, last.tab.href)}`;
  const select = (id: string) => setState((state) => activated(state, id));
  const pin = (id: string, pinned: boolean) => setState((state) => pinnedAs(state, id, pinned));
  // A pinned tab is closed from its menu: in place of its × is its pin, which unpins it.
  const stripTab = (tab: PageTab): StripTab => {
    const title = titleOf(outer, tab.href);
    return {
      id: tab.id,
      title,
      mark: unsaved.has(tab.id) && (
        <Text c="orange" size="sm" aria-label="unsaved changes" title="unsaved changes">●</Text>
      ),
      ...(tab.pinned ? {
        closable: false,
        extra: (
          <ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Unpin ${title}`} title="Unpin" onClick={() => pin(tab.id, false)}>
            <IconPinned size={12} />
          </ActionIcon>
        ),
      } : {}),
    };
  };
  const menu = (id: string) => {
    const pinned = state.tabs.find((tab) => tab.id === id)?.pinned ?? false;
    return (
      <>
        <Menu.Item onClick={() => pin(id, !pinned)}>{pinned ? "Unpin" : "Pin"}</Menu.Item>
        {pinned && <Menu.Item onClick={() => close(id)}>Close</Menu.Item>}
        <Menu.Item onClick={() => setState((state) => closedOthers(state, id))}>Close others</Menu.Item>
        <Menu.Item onClick={() => setState((state) => closedAll(state))}>Close all</Menu.Item>
        <Menu.Item onClick={reopen} disabled={!last}>Reopen closed tab</Menu.Item>
      </>
    );
  };
  return (
    <Box
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
      }}
    >
      {state.tabs.some((tab) => tab.pinned) && (
        <Box style={{ background: "var(--mantine-color-default-hover)" }}>
          <TabStrip label="Pinned pages" tabs={state.tabs.filter((tab) => tab.pinned).map(stripTab)} active={state.active}
            onSelect={select} onClose={close} menu={menu} />
        </Box>
      )}
      <TabStrip
        label="Pages"
        tabs={state.tabs.filter((tab) => !tab.pinned).map(stripTab)}
        active={state.active}
        onSelect={select}
        onClose={close}
        menu={menu}
        actions={reopens && (
          <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Reopen closed tab" title={reopens} onClick={reopen}>
            <IconArrowBackUp size={14} />
          </ActionIcon>
        )}
      />
      <TabTrail router={outer} tab={active} scrolled={scrolled} onGo={(href) => void tabOf(active).router.navigate({ href })}
        onBegin={(above) => setState((state) => begun(state, active.id, above))} />
      <Box style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, position: "relative" }}>
      {state.tabs.map((tab) => {
        const { key, router, mark } = tabOf(tab);
        return (
          <Activity
            key={tab.id}
            mode={tab.id === state.active ? "visible" : "hidden"}
          >
            <Box p="md" pb={hasMap(tab) ? 76 : "md"} style={{ flex: 1, minHeight: 0, overflow: "auto" }} data-page-content
              ref={(box: HTMLDivElement | null) => { if (box) boxes.current.set(tab.id, box); else boxes.current.delete(tab.id); }}
              onScroll={(event) => { if (tab.id === state.active) setScrolled(event.currentTarget.scrollTop > 0); }}>
              <TrailBackContext.Provider value={backs.get(tab.id) ?? null}>
              <InPageTab.Provider value>
                <OpenInTabContext.Provider value={openInTab}>
                <UnsavedContext.Provider value={mark}>
                  <RouterProvider key={key} router={router} />
                </UnsavedContext.Provider>
                </OpenInTabContext.Provider>
              </InPageTab.Provider>
              </TrailBackContext.Provider>
            </Box>
          </Activity>
        );
      })}
      {hasMap(active) && <PageMap at={dots.at} visited={dots.visited} onOpen={openFromMap} />}
      </Box>
      <LeaveDialog
        opened={closing !== null}
        onStay={() => setClosing(null)}
        onLeave={() => {
          if (closing) setState((state) => closed(state, closing));
          if (closing) setUnsaved((set) => without(set, closing));
          setClosing(null);
        }}
      />
    </Box>
  );
}
