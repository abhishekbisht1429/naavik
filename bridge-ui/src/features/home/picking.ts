/** Home's dots as picks for comparison: a launch, an experiment or a config file (a mission's, a session's, or one
 * sessions include) is a side of its own, called as Home writes it beside its dot, its one target its id (the
 * graph's ids are the targets the comparison takes: `launch:<id>`, `experiment:<launch>/<name>`, `file:<path>`). */

import type { SideAsked } from "../comparisons/search";
import type { GraphNode } from "../../ui/graphs";
import { kindName, nameOf } from "./homeGraphStyle";

/** The kinds of file that are compared: what is run, and what it is made of. */
const COMPARED_FILES = new Set(["mission", "session", "fragment"]);

/** What can be picked on Home, as its tray says it. */
export const PICKED_HERE = "a launch, an experiment or a config file";

/** `node` as a side to compare; null: it is not compared (a file that is missing or no config of a run, a launch
 * whose receipt is not here, or one whose id the comparison cannot name). */
export function pickOfNode(node: GraphNode): SideAsked | null {
  const compared = node.data?.type === "launch" || node.data?.type === "experiment" || (node.data?.type === "file" && COMPARED_FILES.has(node.kind));
  return compared && !node.id.includes(",") ? { name: nameOf(node), targets: [node.id] } : null;
}

/** Why a click on `node` picked nothing. */
export function notPickedSays(node: GraphNode): string {
  return `${nameOf(node)} (${kindName(node)}) is not compared: pick ${PICKED_HERE}`;
}
