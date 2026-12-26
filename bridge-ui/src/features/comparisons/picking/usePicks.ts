/** What is picked for comparison, as every page sees it: one list the browser remembers (`ui/kept`), so what is
 * picked on Home and on a mission's page is in the one tray, in whichever page tab it is shown, until it is cleared
 * or compared. */

import { useCallback, useMemo } from "react";

import { useRemembered } from "../../../ui/kept";
import type { SideAsked } from "../search";
import { pickOf, picksOf, toggled, without } from "./picks";

/** What the picks are remembered under: one list for the whole control room. */
const PICKED = "comparisons:picked";
const NONE: SideAsked[] = [];

export interface Picks {
  /** The sides picked, in the order picked: the first is the baseline. */
  picks: SideAsked[];
  /** The pick of these targets (undefined: they are not picked). */
  of: (targets: readonly string[]) => SideAsked | undefined;
  /** Picks `side`, or takes it out when what it names is picked already. */
  toggle: (side: SideAsked) => void;
  /** Takes out the pick called `name`. */
  remove: (name: string) => void;
  clear: () => void;
}

export function usePicks(): Picks {
  const [remembered, setRemembered] = useRemembered<unknown>(PICKED, NONE);
  const picks = useMemo(() => picksOf(remembered), [remembered]);
  const of = useCallback((targets: readonly string[]) => pickOf(picks, targets), [picks]);
  const toggle = useCallback((side: SideAsked) => setRemembered((now: unknown) => toggled(picksOf(now), side)), [setRemembered]);
  const remove = useCallback((name: string) => setRemembered((now: unknown) => without(picksOf(now), name)), [setRemembered]);
  const clear = useCallback(() => setRemembered(NONE), [setRemembered]);
  return useMemo(() => ({ picks, of, toggle, remove, clear }), [picks, of, toggle, remove, clear]);
}
