/** Which layout the Comparisons page shows for a side read against the baseline, named from the bridge's answer
 * alone (`/comparisons/sides`): how the two are related, how the side reads, and what kind of thing each picked.
 * One rule for every comparison; what each layout draws is `overview/sidesLayouts`. Pure. */

import type { Sides } from "./sides";

/** The layouts: runs against runs (the ring with both sides on it, and the verdict); session files against
 * session files (and files they include); mission files against mission files (their plans); where a part sits in
 * its whole; before and after (one trained from the other); and two that are not alternatives to each other. */
export const LAYOUTS = ["runs", "files", "plans", "where_it_sits", "before_and_after", "not_alternatives"] as const;
export type Layout = (typeof LAYOUTS)[number];

/** The layout for side `focus` of `answer` against its baseline (the baseline itself, or a side not read: runs). */
export function layoutOf(answer: Pick<Sides, "sides" | "baseline" | "against">, focus: number): Layout {
  const against = answer.against[focus];
  if (!against) return "runs";
  if (against.reading === "within") return "where_it_sits";
  if (against.related.kind === "stage" && against.related.stages.some((stage) => stage.relation === "trained_from")) return "before_and_after";
  if (against.reading === "not_alternatives" || against.reading === "analyses") return "not_alternatives";
  // What each of the two picked, by kind: every pick of both a file of one sort.
  const picked = [answer.sides[answer.baseline], answer.sides[focus]].map((side) => (side?.picks ?? []).map((pick) => pick.kind));
  const all = (...kinds: string[]) => picked.every((mine) => mine.length > 0 && mine.every((kind) => kinds.includes(kind)));
  if (all("session_file", "included_file")) return "files";
  if (all("mission_file")) return "plans";
  return "runs";
}
