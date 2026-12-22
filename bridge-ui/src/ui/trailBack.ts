/** Where a page's "Back to …" goes: the page before it on its tab's trail,
 * named as the trail names it. Given to each tab's pages by the tab strip;
 * null outside a tab, or with nothing before the page on its trail (then a
 * page's back link goes to what the page belongs to). */

import { createContext } from "react";

export interface TrailBack {
  href: string;
  name: string;
  /** Any page's name as the trail would give it. */
  nameOf: (href: string) => string;
}

export const TrailBackContext = createContext<TrailBack | null>(null);
