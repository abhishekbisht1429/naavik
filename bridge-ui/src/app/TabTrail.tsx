/** The trail of the page tab showing, as a line under the tabs: each page's
 * short name is its route's (`name`), and a tab's first page is preceded by
 * what it belongs to (its route's `above`, and that page's, and so on), read
 * from the address and, for files and launches, the file-and-launch graph. */

import type { AnyRouter } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";

import { useDomain } from "../api/hooks";
import { LIVE_EVERY_MS } from "../features/home/liveGraph";
import { NOT_READ, type Places, placesIn, UNKNOWN, waitsForGraph } from "../features/home/places";
import { type PageTab, trailOf } from "../ui/pageTabs";
import { pageAt } from "../ui/trail";
import { TrailLine } from "../ui/TrailLine";
import { kindOf, pageData, titleOf } from "./pageData";

/** How far up a page's place is looked for. */
const FURTHEST = 6;

/** What the page at `href` belongs to, the furthest up first; undefined while it cannot be said yet. */
export function aboveOf(router: AnyRouter, href: string, places: Places): string[] | undefined {
  const above: string[] = [];
  for (let page = href; above.length < FURTHEST;) {
    const { data, match } = pageData(router, page);
    const next = data?.above?.(match, places);
    if (next === undefined && data?.above) return undefined;
    if (!next) break;
    page = router.buildLocation(next as never).href;
    if (pageAt(page) === pageAt(href) || above.some((each) => pageAt(each) === pageAt(page))) break;
    above.unshift(page);
  }
  return above;
}

/** A page's short name: its route's, else its tab's title; of no page, the address asked for. */
export function nameOf(router: AnyRouter, href: string, places: Places): string {
  if (kindOf(router, href) === undefined) return pageAt(href);
  const { data, match } = pageData(router, href);
  return data?.name?.(match, places) ?? titleOf(router, href);
}

export function TabTrail({ router, tab, scrolled, onGo, onBegin }: {
  router: AnyRouter;
  tab: PageTab;
  /** Its page is scrolled down. */
  scrolled: boolean;
  /** Shows a page of the trail in its tab. */
  onGo: (href: string) => void;
  /** What the trail's first page belongs to is known. */
  onBegin: (above: string[]) => void;
}) {
  const trail = trailOf(tab);
  // The graph is read only for a trail whose start, launches or names need it.
  const launches = trail.pages.flatMap((href) => pageData(router, href).match.params.launch ?? []);
  const needed = launches.length > 0 || (!trail.begun && aboveOf(router, trail.pages[0]!, NOT_READ) === undefined)
    || trail.pages.some((href) => waitsForGraph((places) => nameOf(router, href, places)));
  const read = (places: Places) => launches.every((launch) => places.analyses(launch) !== undefined);
  const graph = useDomain("/api/v1/graphs/file-and-launch", {}, {
    enabled: needed,
    // Read again while a launch on it is not in the graph yet (it was just made).
    refetchInterval: ({ state }) => (state.data?.nodes && !read(placesIn(state.data)) ? LIVE_EVERY_MS : false),
  });
  // The trail is in the control room's frame, which no page's error boundary is round: an answer that is no graph is as none.
  const places = useMemo(() => (graph.data?.nodes ? placesIn(graph.data) : graph.data || graph.isError ? UNKNOWN : NOT_READ), [graph.data, graph.isError]);

  const above = trail.begun ? [] : aboveOf(router, trail.pages[0]!, places) ?? [];
  const start = above.join("\n");
  useEffect(() => {
    if (start !== "") onBegin(start.split("\n"));
    // Once for a start: `onBegin` is made anew each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id, start]);

  return (
    <TrailLine at={trail.at} scrolled={scrolled} onGo={onGo}
      pages={trail.pages.map((href) => ({ href, name: nameOf(router, href, places), title: titleOf(router, href) }))} />
  );
}
