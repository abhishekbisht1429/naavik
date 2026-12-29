/** What is picked for comparison, on any page (a mission's configurations, Home's launches, experiments and config
 * files): the sides the Comparisons page will compare, in the order picked (the first its baseline). Each is a side
 * as the page's address says one (`SideAsked`: a name, and its targets as the bridge takes them). Pure. */

import { comparisonSearch, type SideAsked, sideName } from "../search";

/** What a pick is, whatever it is called: its targets, in any order. */
export function pickKey(targets: readonly string[]): string {
  return [...new Set(targets)].sort().join(",");
}

/** The pick of `targets` among `picks` (undefined: they are not picked). */
export function pickOf(picks: readonly SideAsked[], targets: readonly string[]): SideAsked | undefined {
  const key = pickKey(targets);
  return picks.find((pick) => pickKey(pick.targets) === key);
}

/** `name` as a side may be called among `picks`: as the bridge reads a name, and no other pick's (the second
 * `train.yaml` is `train.yaml (2)`). */
export function uniqueName(picks: readonly SideAsked[], name: string): string {
  const wanted = sideName(name.trim()) || "side";
  const taken = new Set(picks.map((pick) => pick.name));
  if (!taken.has(wanted)) return wanted;
  for (let count = 2; ; count += 1) if (!taken.has(`${wanted} (${count})`)) return `${wanted} (${count})`;
}

/** `picks` with `side` picked (last, under a name of its own), or taken out when what it names is picked already;
 * one that names nothing changes nothing. */
export function toggled(picks: readonly SideAsked[], side: SideAsked): SideAsked[] {
  if (side.targets.length === 0) return [...picks];
  const had = pickOf(picks, side.targets);
  if (had) return picks.filter((pick) => pick !== had);
  return [...picks, { name: uniqueName(picks, side.name), targets: [...side.targets] }];
}

/** `picks` without the one called `name`. */
export function without(picks: readonly SideAsked[], name: string): SideAsked[] {
  return picks.filter((pick) => pick.name !== name);
}

/** The picks a browser remembered (anything else it holds is dropped): read as the Comparisons page reads the sides
 * of its address, so what the tray shows is what that page will compare. */
export function picksOf(remembered: unknown): SideAsked[] {
  return comparisonSearch({ sides: remembered }).sides ?? [];
}
