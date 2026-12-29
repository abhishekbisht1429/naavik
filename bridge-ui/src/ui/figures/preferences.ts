/** How curves are drawn and asked for, as the reader set it in this
 * browser ("Figure settings" on a curves figure; kept in local storage
 * under `naavik.figures`). Every value is checked when read: one that is
 * not offered, from an older version or written by hand, reads as its
 * default. */

import { useLocalStorage } from "@mantine/hooks";
import { useCallback } from "react";

import { RANGE_WIDTHS } from "./range";

export interface FigurePreferences {
  /** The most points a line is drawn with (asked of the bridge as `max_points`). */
  pointsPerLine: number;
  /** How often a running experiment's curves are asked for what changed (ms; null: not at all). */
  runningEveryMs: number | null;
  /** How often compared sessions' curves are asked for what changed (ms; null: not at all). */
  comparedEveryMs: number | null;
  /** How many of the last iterations a running curve longer than that opens on, following them (null: all). */
  runningOpensOn: number | null;
}

/** What each preference may be, its default first. */
export const PREFERENCE_CHOICES: { [Key in keyof FigurePreferences]: readonly FigurePreferences[Key][] } = {
  pointsPerLine: [2_000, 500, 1_000, 5_000, 10_000],
  runningEveryMs: [3_000, 1_000, 10_000, 30_000, null],
  comparedEveryMs: [10_000, 3_000, 30_000, 60_000, null],
  runningOpensOn: [10_000, null, ...RANGE_WIDTHS.filter((width) => width !== 10_000)],
};

export const FIGURE_PREFERENCES_KEY = "naavik.figures";

const DEFAULTS = Object.fromEntries(Object.entries(PREFERENCE_CHOICES).map(([key, choices]) => [key, choices[0]])) as unknown as FigurePreferences;

/** `stored` read as preferences: each value offered, else its default. */
export function preferencesOf(stored: unknown): FigurePreferences {
  const given = typeof stored === "object" && stored !== null ? stored as Record<string, unknown> : {};
  const read = (key: keyof FigurePreferences) =>
    (PREFERENCE_CHOICES[key] as readonly unknown[]).includes(given[key]) ? given[key] : DEFAULTS[key];
  return Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, read(key as keyof FigurePreferences)])) as unknown as FigurePreferences;
}

function parsed(text: string | undefined): FigurePreferences {
  try {
    return preferencesOf(text === undefined ? {} : JSON.parse(text));
  } catch {
    return DEFAULTS;
  }
}

/** The preferences, and a change to some of them. */
export function useFigurePreferences(): [FigurePreferences, (change: Partial<FigurePreferences>) => void] {
  const [preferences, setPreferences] = useLocalStorage<FigurePreferences>({
    key: FIGURE_PREFERENCES_KEY, defaultValue: DEFAULTS, getInitialValueInEffect: false,
    serialize: (value) => JSON.stringify(value), deserialize: parsed,
  });
  const change = useCallback((given: Partial<FigurePreferences>) => setPreferences((now) => preferencesOf({ ...now, ...given })), [setPreferences]);
  return [preferences, change];
}
