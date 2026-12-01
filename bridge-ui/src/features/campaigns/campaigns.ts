/** Campaigns as the control room shows them: which campaign a file is in
 * (by the folders the bridge gives), and which sessions and missions use a
 * shared component. */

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

/** How a run-length field is offered: "max_iterations" -> iterations. */
export function lengthLabel(field: string): { choice: string; input: string } {
  const unit = field === "max_iterations" ? "iterations" : field.replace(/_/g, " ");
  return { choice: `by ${unit}`, input: unit.charAt(0).toUpperCase() + unit.slice(1) };
}
