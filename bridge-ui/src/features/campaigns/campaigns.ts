/** Campaigns as the control room shows them: which campaign a file is in
 * (by the folders the bridge gives), and which sessions and missions use a
 * shared component. */

import { missionNameOf, utcStamp } from "../launches/launchIds";
import type { Model } from "../../api/models";

export type Campaign = Model<"CampaignView">;
export type ConfigFile = Model<"ConfigFileView">;
export type Reference = Model<"ReferenceView">;

/** The campaign whose folder holds `path`, or null. */
export function campaignOf(campaigns: Campaign[], path: string): Campaign | null {
  return campaigns.find((campaign) => path.startsWith(`${campaign.folder}/`)) ?? null;
}

/** The sessions and missions that use `path`: those naming it, and those
 * naming them (a fragment included by a session a mission runs), sorted. */
export function usedBy(files: ConfigFile[], references: Reference[], path: string): string[] {
  const kinds = new Map(files.map((file) => [file.path, file.kind]));
  const found = new Set<string>();
  const waiting = [path];
  while (waiting.length > 0) {
    const target = waiting.pop()!;
    for (const reference of references) {
      if (reference.target === target && reference.source !== path && !found.has(reference.source)) {
        found.add(reference.source);
        waiting.push(reference.source);
      }
    }
  }
  return [...found].filter((source) => ["session", "mission"].includes(kinds.get(source) ?? "")).sort();
}

/** Where a new mission file from the session `session` goes by default:
 * its campaign's missions folder (`missions/` for a session in none). */
export function newMissionPath(campaigns: Campaign[], session: string, name: string): string {
  const campaign = campaignOf(campaigns, session);
  return `${campaign ? `${campaign.folder}/` : ""}missions/${name}.yaml`;
}

/** The folder of a campaign's missions folder that new analyses of launches go in. */
export const LAUNCH_ANALYSIS_FOLDER = "launch-analysis";

/** Where a new mission file analysing the launch `analysed` with the analysis session `session` goes by
 * default: `launch-analysis/` of that session's campaign's missions folder (a campaign's session runs only
 * from its own campaign's mission files), named `<name>-<the launch's mission name>-<UTC time>`, so each
 * analysis is a file of its own and none is in another's way. */
export function newAnalysisMissionPath(campaigns: Campaign[], session: string, name: string, analysed: string,
  now: Date): string {
  return newMissionPath(campaigns, session, `${LAUNCH_ANALYSIS_FOLDER}/${name}-${missionNameOf(analysed)}-${utcStamp(now)}`);
}

/** How a run-length field is offered: "max_iterations" -> iterations. */
export function lengthLabel(field: string): { choice: string; input: string } {
  const unit = field === "max_iterations" ? "iterations" : field.replace(/_/g, " ");
  return { choice: `by ${unit}`, input: unit.charAt(0).toUpperCase() + unit.slice(1) };
}
