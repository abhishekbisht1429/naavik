/** Checkpoint fields and the references they may hold. A field whose
 * schema says `x-naavik-checkpoint` holds a checkpoint: a path, or a
 * reference to a launch's checkpoint, `launch:<launch id>/<experiment>@<iteration or latest>`,
 * that a launch resolves where its run starts (`naavik.session.checkpoint_references`). */

import type { Schema } from "../configs/session";

/** The schema keyword marking a checkpoint field (`naavik.components.json_schema.CHECKPOINT_KEYWORD`). */
export const CHECKPOINT_KEYWORD = "x-naavik-checkpoint" as const;

const PREFIX = "launch:";
const LATEST = "latest";
const REFERENCE = /^launch:([^/\s@]+)\/([^@\s]+)@(\d+|latest)$/;

/** One launch's checkpoint: of `experiment`, at `iteration` (null: its newest complete one when the launch that
 * reads it is compiled). */
export interface CheckpointReference {
  launch: string;
  experiment: string;
  iteration: number | null;
}

/** Whether `schema` is a checkpoint field's. */
export function isCheckpointField(schema: Schema | null | undefined): boolean {
  return schema?.[CHECKPOINT_KEYWORD] === true;
}

/** `reference` as a field holds it. */
export function referenceText(reference: CheckpointReference): string {
  return `${PREFIX}${reference.launch}/${reference.experiment}@${reference.iteration ?? LATEST}`;
}

/** Whether `text` is meant as a reference (it starts as one does), well written or not. */
export function looksLikeReference(text: string): boolean {
  return text.trim().startsWith(PREFIX);
}

/** The reference `text` writes; null when it writes none (a path, or a reference badly written). */
export function parseReference(text: string): CheckpointReference | null {
  const found = text.trim().match(REFERENCE);
  if (!found) return null;
  const [, launch, experiment, which] = found as unknown as [string, string, string, string];
  return { launch, experiment, iteration: which === LATEST ? null : Number(which) };
}

/** What a checkpoint field holding `text` takes, in words: a reference said plainly, what is wrong with one badly
 * written, or null for a path (or nothing). */
export function referenceSaid(text: string): { said: string; wrong: boolean } | null {
  if (!looksLikeReference(text)) return null;
  const reference = parseReference(text);
  if (!reference) return {
    said: "not a checkpoint reference: write launch:<launch id>/<experiment>@<iteration or latest>",
    wrong: true,
  };
  const which = reference.iteration === null ? "its newest complete checkpoint when launched" : `iteration ${reference.iteration}`;
  return { said: `${reference.experiment} of ${reference.launch}, ${which}; found where the run starts`, wrong: false };
}
