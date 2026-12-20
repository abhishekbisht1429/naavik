/** Deletions said in plain words: what is in the way of one, and the results it keeps. */

import type { Model } from "../../api/models";

/** How something names what would be deleted, by the relation the bridge gives (`BlockerView.reason`). */
const NAMES_IT: Record<string, string> = {
  includes: "includes",
  runs: "runs",
  uses_project: "uses as its project file",
  installs: "installs",
  runs_after: "runs after",
  analyses: "analyses the checkpoints of",
  trained_from: "was trained from the checkpoints of",
  launched_from: "was launched from",
};

/** One thing in the way of a deletion, as a sentence. */
export function blockerText(blocker: Model<"BlockerView">): string {
  if (blocker.reason === "running") return `${blocker.name} is still running: cancel it first`;
  return `${blocker.name} ${NAMES_IT[blocker.reason] ?? blocker.reason} ${blocker.of}`;
}

/** The results a deletion keeps, by host: "Their results stay on gpu-box." */
export function keptText(kept: Model<"KeptResultsView">[]): string {
  const hosts = [...new Set(kept.map((item) => item.host ?? "their hosts"))];
  const whose = kept.length === 1 ? "Its launch's results stay" : "The launches' results stay";
  return `${whose} on ${hosts.join(", ")}: nothing on a host is touched.`;
}
