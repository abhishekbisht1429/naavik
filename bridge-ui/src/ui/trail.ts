/** A page tab's trail, as pure state: the pages it went through, oldest
 * first, and which of them it shows. Following a link adds its page after the
 * one showing (those after that are cut); a page already on the trail is gone
 * back to, never added twice. It only looks at the address a tab arrives at, so
 * links, back, forward and the address bar all move it one way. */

export interface Trail {
  /** The pages' addresses, as each was last shown (its search and hash too). */
  pages: string[];
  /** Which of them is showing. */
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
const put = (pages: string[], at: number, href: string) => pages.map((page, index) => (index === at ? href : page));

/** The trail once its tab is at `href`. `replaces`: the address took the place of the one showing (a form giving
 * way to what it made, an address normalized), rather than being gone to from it. */
export function visited(trail: Trail, href: string, replaces = false): Trail {
  const { pages, at } = trail;
  if (pages[at] === href) return trail;
  const found = placeOn(pages, href);
  if (replaces && found !== at) {
    const others = pages.filter((_, index) => index !== at);
    const there = placeOn(others, href);
    if (there >= 0) return { ...trail, pages: put(others, there, href), at: there };
    return { ...trail, pages: put(pages, at, href) };
  }
  if (found >= 0) return { ...trail, pages: put(pages, found, href), at: found };
  const next = [...pages.slice(0, at + 1), href];
  const cut = Math.max(0, next.length - LONGEST_TRAIL);
  return { ...trail, pages: next.slice(cut), at: next.length - 1 - cut, ...(cut > 0 ? { begun: true as const } : {}) };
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
  return { pages, at, ...(begun === true ? { begun } : {}) };
}
