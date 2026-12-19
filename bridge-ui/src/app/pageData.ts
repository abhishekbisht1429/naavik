/** What a route says of its page (`staticData`), and what the pages at
 * addresses are by it: their tabs' titles, kinds and places. */

import type { AnyRouter } from "@tanstack/react-router";

import type { Places } from "../features/home/places";

/** A page's address, read: its route's params and its search. */
export interface PageMatch {
  params: Record<string, string>;
  search: Record<string, unknown>;
}

/** A page, as a link to it is written. */
export interface PageLink {
  to: string;
  params?: Record<string, string>;
  search?: Record<string, unknown>;
}

/** Its tab's title, its kind of view (pages of one kind follow each other in
 * a tab), its short name on a trail (none: its title), the page it belongs
 * to (none: to no page; null: none is known; undefined: not read yet), and
 * the dot (or ring) it is on the map (none: it is not on it). */
export interface RouteTitle {
  kind?: string;
  title: (match: PageMatch) => string;
  name?: (match: PageMatch, places: Places) => string;
  above?: (match: PageMatch, places: Places) => PageLink | null | undefined;
  dot?: (match: PageMatch) => string;
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption extends Partial<RouteTitle> {}
}

/** What the deepest route of the page at `href` with a title says, and the address read (matched by address
 * alone, so a page not shown yet has it). `data` undefined: no page is there. */
export function pageData(router: AnyRouter, href: string): { data?: RouteTitle; match: PageMatch } {
  const url = new URL(href, "http://control.room");
  const [routes, params] = router.getMatchedRoutes(url.pathname);
  const data = [...routes].reverse().map((route) => route.options.staticData as Partial<RouteTitle> | undefined)
    .find((each): each is RouteTitle => each?.title !== undefined);
  return { ...(data ? { data } : {}), match: { params, search: Object.fromEntries(url.searchParams) } };
}

/** The title of the page at `href`. */
export function titleOf(router: AnyRouter, href: string): string {
  const { data, match } = pageData(router, href);
  return data?.title(match) ?? href;
}

/** The kind of view of the page at `href` (undefined: no page is there). */
export function kindOf(router: AnyRouter, href: string): string | undefined {
  const [routes] = router.getMatchedRoutes(new URL(href, "http://control.room").pathname);
  return (routes.at(-1)?.options.staticData as Partial<RouteTitle> | undefined)?.kind;
}
