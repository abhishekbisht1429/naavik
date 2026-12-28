/** A page tab's trail, as pure state: the way to the page it shows, oldest
 * first, that page last. Following a link adds its page; going to a page on
 * the trail, however (a click on it, a link, back), takes those after it off,
 * so a page is never on it twice nor left on it once gone back from. A page is
 * its path: where the file (or launch) it is of is moved or deleted, the trail
 * follows (`readdressed`). It only looks at the address a tab arrives at, so
 * links, back, forward and the address bar all move it one way. */

export interface Trail {
  /** The pages' addresses, as each was last shown (its search and hash too). */
  pages: string[];
  /** Which of them is showing: the last. */
  at: number;
  /** What its first page belongs to is on it already (`begunWith`), or was cut for length. */
  begun?: true;
}

/** How many pages a trail keeps: older ones are forgotten. */
export const LONGEST_TRAIL = 20;

/** The page at `href`, whatever its search and hash, however its path is written (`a/b`, `a%2Fb`). */
export function pageAt(href: string): string {
  const path = href.split(/[?#]/, 1)[0]!;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The trail of a tab that has been at one page. */
export function trailFrom(href: string): Trail {
  return { pages: [href], at: 0 };
}

const placeOn = (pages: string[], href: string) => pages.findIndex((page) => pageAt(page) === pageAt(href));

/** The trail once its tab is at `href`. `replaces`: the address took the place of the one showing (a form giving
 * way to what it made, an address normalized), rather than being gone to from it. */
export function visited(trail: Trail, href: string, replaces = false): Trail {
  const { pages, at } = trail;
  if (pages[at] === href) return trail;
  const before = pages.slice(0, replaces ? at : at + 1);
  const found = placeOn(before, href);
  const next = [...(found >= 0 ? before.slice(0, found) : before), href];
  const cut = Math.max(0, next.length - LONGEST_TRAIL);
  return { ...trail, pages: next.slice(cut), at: next.length - 1 - cut, ...(cut > 0 ? { begun: true as const } : {}) };
}

/** The trail with each page at the address `to` gives it (null: it is gone, and off the trail; the one showing
 * stays where it is then): two that are one page now are on it once. */
export function readdressed(trail: Trail, to: (href: string) => string | null): Trail {
  const showing = trail.pages[trail.at]!;
  const pages = [...trail.pages.slice(0, trail.at).flatMap((href) => to(href) ?? []), to(showing) ?? showing];
  const { at: _, pages: __, ...rest } = trail;
  return { ...rest, ...pages.slice(1).reduce<Trail>((way, href) => visited(way, href), trailFrom(pages[0]!)) };
}

/** The trail begun with what its first page belongs to (`above`, the furthest up first): those not on it yet. */
export function begunWith(trail: Trail, above: string[]): Trail {
  const missing = above.filter((href) => placeOn(trail.pages, href) < 0);
  return { pages: [...missing, ...trail.pages], at: trail.at + missing.length, begun: true };
}

/** A trail read from what was kept, for a tab at `href`; undefined when it is not one. */
export function readTrail(value: unknown, href: string): Trail | undefined {
  const { pages, at, begun } = (value ?? {}) as Partial<Trail>;
  if (!Array.isArray(pages) || pages.length === 0 || pages.length > LONGEST_TRAIL * 2 || !pages.every((page) => typeof page === "string")) return undefined;
  if (typeof at !== "number" || pages[at] !== href) return undefined;
  // One kept before going back took the later pages off is of the way to its page only.
  return { pages: pages.slice(0, at + 1), at, ...(begun === true ? { begun } : {}) };
}
