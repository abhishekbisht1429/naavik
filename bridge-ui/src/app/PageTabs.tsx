/** The main area's page tabs. A link opens its page in the tab it is
 * clicked in (a tool window's or the top bar's: in the tab showing);
 * with Cmd or Ctrl held, or with the middle button, in a tab of its own.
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

/** A route's title in its tab, said by the route (`staticData.title`). */
export interface RouteTitle {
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

export function PageTabs() {
  const outer = useRouter();
  const href = useLocation({ select: (location) => location.href });
  const [state, setState] = useState<PageTabState>(() => readTabs(href));
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const [closing, setClosing] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const current = useRef(state);
  current.current = state;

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
        const stop = history.subscribe(() => {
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

  // The address bar is the tab showing.
  const active = activeTab(state);
  useEffect(() => {
    if (outer.history.location.href !== active.href)
      outer.history.push(active.href);
  }, [outer, active.id, active.href]);

  // An address from outside the tabs (a tool window's link, back and
  // forward): the tab already at it shows, else the tab showing goes there.
  useEffect(() => {
    const now = activeTab(current.current);
    if (href === now.href) return;
    const open = current.current.tabs.find((tab) => tab.href === href);
    if (open) {
      setState((state) => activated(state, open.id));
      return;
    }
    const { router } = tabOf(now);
    void router.navigate({ href }).then(() => {
      // Not left (its unsaved changes kept): the address bar says so again.
      const there = router.history.location.href;
      if (there !== href && activeTab(current.current).id === now.id)
        outer.history.replace(there);
    });
  }, [href, outer, tabOf]);

  // Cmd/Ctrl-click or a middle click on a link of the control room: a tab of its own.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!wantsTab(event)) return;
      const link = (event.target as Element | null)?.closest?.(
        "a[href]",
      ) as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.hasAttribute("download"))
        return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      event.preventDefault();
      event.stopPropagation();
      setState((state) =>
        opened(state, `${url.pathname}${url.search}${url.hash}`),
      );
    };
    window.addEventListener("click", onClick, true);
    window.addEventListener("auxclick", onClick, true);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("auxclick", onClick, true);
    };
  }, []);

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
                      ? "2px solid var(--mantine-primary-color-filled)"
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
            <Box p="md" style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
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
