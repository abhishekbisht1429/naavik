/** The main area's page tabs. A link to a page already open in a tab shows
 * that tab, wherever the link is, so a page is never open twice. Else a link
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
 * showing; the open tabs are kept per browser (`pageTabs`). */

import {
  ActionIcon,
  Box,
  Group,
  Menu,
  Text,
  UnstyledButton,
} from "@mantine/core";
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
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  activated,
  activeTab,
  closed,
  closedAll,
  closedOthers,
  followed,
  navigated,
  opened,
  type PageTab,
  type PageTabState,
  readTabs,
  saveTabs,
} from "../ui/pageTabs";
import { LeaveDialog, UnsavedContext } from "../ui/unsaved";

/** Whether the routes are drawn in a tab (the page alone) or not (the
 * control room's frame, with the tabs in it). */
export const InPageTab = createContext(false);

/** What a route says of its page (`staticData`): its tab's title, and its
 * kind of view (pages of one kind follow each other in a tab). */
export interface RouteTitle {
  kind?: string;
  title: (match: {
    params: Record<string, string>;
    search: Record<string, unknown>;
  }) => string;
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption extends Partial<RouteTitle> {}
}

/** The title of the page at `href`: of the deepest of its routes that has
 * one (matched by address alone, so a tab not shown yet has its title). */
export function titleOf(router: AnyRouter, href: string): string {
  const url = new URL(href, "http://control.room");
  const [routes, params] = router.getMatchedRoutes(url.pathname);
  const search = Object.fromEntries(url.searchParams);
  for (const route of [...routes].reverse()) {
    const title = (route.options.staticData as Partial<RouteTitle> | undefined)
      ?.title;
    if (title) return title({ params, search });
  }
  return href;
}

/** The kind of view of the page at `href` (undefined: no page is there). */
export function kindOf(router: AnyRouter, href: string): string | undefined {
  const [routes] = router.getMatchedRoutes(
    new URL(href, "http://control.room").pathname,
  );
  const data = routes.at(-1)?.options.staticData as
    | Partial<RouteTitle>
    | undefined;
  return data?.kind;
}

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

/** Whether two addresses are one place, written differently (`a/b` and `a%2Fb`, parameters in another
 * order): the address bar's change to it is a replace, not a step back would undo. */
export function samePlace(a: string, b: string): boolean {
  const read = (href: string) => {
    const url = new URL(href, "http://control.room");
    const parameters = [...url.searchParams.entries()].sort(([x], [y]) => x.localeCompare(y));
    return JSON.stringify([decodeURIComponent(url.pathname), parameters, decodeURIComponent(url.hash)]);
  };
  return read(a) === read(b);
}

export function PageTabs() {
  const outer = useRouter();
  const href = useLocation({ select: (location) => location.href });
  const [state, setState] = useState<PageTabState>(() => readTabs(href));
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const [closing, setClosing] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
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
      });
    },
    [outer],
  );

  /** How the showing tab's own history last moved (PUSH, REPLACE, ...), until the address follows it. */
  const tabMoved = useRef<string | null>(null);

  // Each tab's router, made when it is first shown.
  const routers = useRef(
    new Map<
      string,
      { router: AnyRouter; stop: () => void; mark: (unsaved: boolean) => void }
    >(),
  );
  const tabOf = useCallback(
    (tab: PageTab) => {
      let made = routers.current.get(tab.id);
      if (!made) {
        const history = createMemoryHistory({ initialEntries: [tab.href] });
        const router = createRouter({
          routeTree: outer.routeTree,
          history,
        }) as AnyRouter;
        let page = history.location.pathname;
        const stop = history.subscribe(({ action }) => {
          tabMoved.current = action.type;
          // Another page: what the last one had unsaved is gone with it.
          if (history.location.pathname !== page)
            setUnsaved((set) => without(set, tab.id));
          page = history.location.pathname;
          setState((now) => navigated(now, tab.id, history.location.href));
        });
        const mark = (flag: boolean) =>
          setUnsaved((set) =>
            flag
              ? set.has(tab.id)
                ? set
                : new Set(set).add(tab.id)
              : without(set, tab.id),
          );
        made = { router, stop, mark };
        routers.current.set(tab.id, made);
      }
      return made;
    },
    [outer],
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
  // A tab's page replaced in its own history (its address normalized as it opens, a form giving way to what it
  // made) replaces the address too, so back goes where the page was opened from; anything else is a step.
  const ownChange = useRef(false);
  useEffect(() => {
    if (outer.history.location.href === active.href) return;
    ownChange.current = true;
    if (tabMoved.current === "REPLACE" || samePlace(outer.history.location.href, active.href)) outer.history.replace(active.href);
    else outer.history.push(active.href);
    tabMoved.current = null;
    ownChange.current = false;
  }, [outer, active.id, active.href]);

  // An address from outside the tabs: the tab already at it shows. Else a
  // page followed (a tool window made it) is as a link to it; back and
  // forward move the tab showing.
  useEffect(
    () =>
      outer.history.subscribe(({ location, action }) => {
        if (ownChange.current) return;
        const href = location.href;
        const now = activeTab(current.current);
        if (href === now.href) return;
        const next =
          action.type === "PUSH"
            ? follow(href)
            : current.current.tabs.some((tab) => tab.href === href)
              ? opened(current.current, href)
              : current.current;
        if (next.active !== now.id) {
          setState(next);
          return;
        }
        const { router } = tabOf(now);
        void router.navigate({ href }).then(() => {
          // Not left (its unsaved changes kept): the address bar says so again.
          const there = router.history.location.href;
          if (there !== href && activeTab(current.current).id === now.id) {
            ownChange.current = true;
            outer.history.replace(there);
            ownChange.current = false;
          }
        });
      }),
    [outer, tabOf, follow],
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
      setState(next);
    };
    window.addEventListener("click", onClick, true);
    window.addEventListener("auxclick", onClick, true);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("auxclick", onClick, true);
    };
  }, [outer, follow]);

  // Closing or reloading the control room with unsaved changes asks first.
  useEffect(() => {
    if (unsaved.size === 0) return;
    const onLeave = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [unsaved]);

  const close = (id: string) =>
    unsaved.has(id) ? setClosing(id) : setState((state) => closed(state, id));
  const onTabMouse = (id: string) => (event: ReactMouseEvent) => {
    if (event.button === 1) {
      event.preventDefault();
      close(id);
    }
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
      <Group
        role="tablist"
        aria-label="Pages"
        gap={0}
        wrap="nowrap"
        style={{
          overflowX: "auto",
          scrollbarWidth: "thin",
          paddingBottom: 10,
          flexShrink: 0,
          borderBottom: "1px solid var(--mantine-color-default-border)",
        }}
      >
        {state.tabs.map((tab) => {
          const title = titleOf(outer, tab.href);
          const selected = tab.id === state.active;
          return (
            <Menu
              key={tab.id}
              opened={menu === tab.id}
              // Opened by a right click only (below): a plain click, which selects the tab, must not.
              onChange={(open) => !open && setMenu(null)}
              position="bottom-start"
            >
              <Menu.Target>
                <Group
                  gap={2}
                  wrap="nowrap"
                  pl="sm"
                  pr={4}
                  py={4}
                  onAuxClick={onTabMouse(tab.id)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu(tab.id);
                  }}
                  style={{
                    flexShrink: 0,
                    borderRight:
                      "1px solid var(--mantine-color-default-border)",
                    borderBottom: selected
                      ? "2px solid var(--ui-highlight)"
                      : "2px solid transparent",
                    background: selected
                      ? "var(--mantine-color-body)"
                      : undefined,
                  }}
                >
                  <UnstyledButton
                    role="tab"
                    aria-selected={selected}
                    onClick={() =>
                      setState((state) => activated(state, tab.id))
                    }
                  >
                    <Text
                      size="sm"
                      truncate
                      maw={240}
                      fw={selected ? 600 : 400}
                    >
                      {title}
                    </Text>
                  </UnstyledButton>
                  {unsaved.has(tab.id) && (
                    <Text
                      c="orange"
                      size="sm"
                      aria-label="unsaved changes"
                      title="unsaved changes"
                    >
                      ●
                    </Text>
                  )}
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    color="gray"
                    aria-label={`Close ${title}`}
                    onClick={() => close(tab.id)}
                  >
                    ×
                  </ActionIcon>
                </Group>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  onClick={() =>
                    setState((state) => closedOthers(state, tab.id))
                  }
                >
                  Close others
                </Menu.Item>
                <Menu.Item
                  onClick={() => setState((state) => closedAll(state))}
                >
                  Close all
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          );
        })}
      </Group>
      {state.tabs.map((tab) => {
        const { router, mark } = tabOf(tab);
        return (
          <Activity
            key={tab.id}
            mode={tab.id === state.active ? "visible" : "hidden"}
          >
            <Box p="md" style={{ flex: 1, minHeight: 0, overflow: "auto" }} data-page-content>
              <InPageTab.Provider value>
                <UnsavedContext.Provider value={mark}>
                  <RouterProvider router={router} />
                </UnsavedContext.Provider>
              </InPageTab.Provider>
            </Box>
          </Activity>
        );
      })}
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
