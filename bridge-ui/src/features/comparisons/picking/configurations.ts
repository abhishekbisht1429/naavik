/** Picking a mission's configurations for comparison, on its overview: each one picked is a side called as the
 * configuration is (A1), its targets its experiments (`configurationSide`: as a side split into its configurations
 * is taken apart). What the ring and the tree are given to mark those picked and to say what a click does. */

import { useCallback, useMemo } from "react";

import type { Overview } from "../overview/overview";
import { configurationSide } from "../sides";
import { usePicks } from "./usePicks";

/** The configurations picked, as a drawing of them shows it. */
export interface ConfigurationPicking {
  /** Picking is on: a click on a configuration picks it (or takes it out) in place of selecting it. */
  on: boolean;
  /** Those picked (by index): each wears the mark, picking or not. */
  picked: ReadonlySet<number>;
  /** Why one cannot be picked (null: it can). */
  refused: (index: number) => string | null;
}

/** Why a configuration no experiment ran is not picked. */
export const NOT_RUN = "nobody ran it: there is nothing of it to compare";

/** What a click on configuration `index` does while picking, by the pointer (null: not picking). */
export function pickSays(picking: ConfigurationPicking | undefined, index: number): string | null {
  if (!picking?.on) return null;
  return picking.refused(index) ?? (picking.picked.has(index) ? "click: take it out of the comparison" : "click: pick it to compare");
}

/** The overview's configurations among what is picked (`on`: the page is picking), and the click that picks one. */
export function useConfigurationPicking(overview: Pick<Overview, "configurations">, names: readonly string[], on: boolean):
  { picking: ConfigurationPicking; toggle: (index: number) => void } {
  const { of, toggle: togglePick } = usePicks();
  const configurations = overview.configurations;
  const picking = useMemo<ConfigurationPicking>(() => ({
    on,
    picked: new Set(configurations.flatMap((configuration, index) => (configuration.experiments.length > 0 && of(configuration.experiments) ? [index] : []))),
    refused: (index) => (configurations[index]?.experiments.length ? null : NOT_RUN),
  }), [on, configurations, of]);
  const toggle = useCallback((index: number) => {
    const configuration = configurations[index];
    if (configuration?.experiments.length) togglePick(configurationSide(names[index] ?? configuration.key, configuration.experiments));
  }, [configurations, names, togglePick]);
  return { picking, toggle };
}
