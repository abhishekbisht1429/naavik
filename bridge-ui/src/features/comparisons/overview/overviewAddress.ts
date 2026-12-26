/** Where a mission's overview opens, as its page's address says it: the configuration selected (by the key the
 * core gives it, or by one of its experiments), the launch lit, what it is scored by. Every link to an overview is
 * made here (`overviewLink`), and the overview writes its own back, so a copied address opens the same view. */

import type { AnalysisAsked, Difference, Overview, OverviewAsked, RecordedAsked } from "./overview";

export interface OverviewAt {
  /** The configuration selected, by its key (`configuration.key`). */
  configuration?: string;
  /** The configuration selected, by one of its experiments (`<launch>/<name>`). */
  experiment?: string;
  /** What every configuration shares is what is selected (the ring's middle, the tree's root): shown in place of
   * the configuration selected, until one is selected again. */
  shared?: true;
  /** The launch lit (its configurations shown, the rest faded), by its id. */
  launch?: string;
  /** What it is scored by (the Outcome chosen; its launches are the page's own). */
  scored?: Omit<OverviewAsked, "launches">;
  /** Scored by what this analysis mission file recorded (its first entry), once the overview lists its entries:
   * a link from a page that knows the analysis but not which of its quantities. */
  analysis?: string;
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const flag = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Of a value: only its own keys, those undefined left out. */
function kept<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, each]) => each !== undefined)) as T;
}

function analysisOf(value: unknown): AnalysisAsked | undefined {
  const given = record(value);
  const quantity = text(given?.quantity);
  if (!given || !quantity) return undefined;
  const checkpoint = given.checkpoint === "best" ? "best" : "latest";
  return kept({
    file: text(given.file) ?? null, quantity, settings: record(given.settings) ?? {}, part: text(given.part),
    field: text(given.field), checkpoint, higherIsBetter: flag(given.higherIsBetter) ?? true,
  }) as AnalysisAsked;
}

function recordedOf(value: unknown): RecordedAsked | undefined {
  const given = record(value);
  const quantity = text(given?.quantity);
  if (!given || !quantity) return undefined;
  return kept({ ...given, quantity, field: text(given.field), part: text(given.part) }) as RecordedAsked;
}

/** What `search` (the mission page's address, parsed) says of the overview; what it does not say well, left out. */
export function overviewAt(search: Record<string, unknown>): OverviewAt {
  const scored = record(search.scored);
  const asked = scored ? kept({
    metric: text(scored.metric), higherIsBetter: flag(scored.higherIsBetter), reading: text(scored.reading),
    analysis: analysisOf(scored.analysis), recorded: recordedOf(scored.recorded),
  }) : null;
  return kept({
    configuration: text(search.configuration), experiment: text(search.experiment), shared: search.shared === true ? true as const : undefined,
    launch: text(search.launch),
    scored: asked && Object.keys(asked).length ? asked : undefined, analysis: text(search.analysis),
  });
}

/** The link to `file`'s overview, opened `at`. */
export function overviewLink(file: string, at: OverviewAt = {}) {
  return { to: "/missions/$" as const, params: { _splat: file }, search: { tab: "overview" as const, ...kept(at) } };
}

/** The mission page that launches a configuration again (`file`'s builder, opened with a new job of it): from the
 * session file `sessionFile`, with the settings it changed (`changed`, of `overview`'s settings) as overrides. */
export function againLink(file: string, overview: Pick<Overview, "facts">, changed: readonly Pick<Difference, "fact" | "value">[],
  again: { job: string; name: string; sessionFile: string }) {
  const overrides = changed.map((difference) => {
    const fact = overview.facts[difference.fact]!;
    return { ...(fact.component ? { component: fact.component } : {}), path: fact.path.join("."), value: difference.value.value };
  });
  return {
    to: "/missions/$" as const, params: { _splat: file },
    search: { edit: true as const, again: { job: again.job, name: again.name, config_file: again.sessionFile, overrides } },
  };
}
