/** A graph's settings, as the reader set them in this browser: the kinds
 * shown, how dots are coloured and the colour groups hidden, the rings,
 * every name, tiers, lone dots, the forces and how far a local graph
 * reaches. Kept in local storage under `naavik.graphs.<name>`, a name each
 * graph is given (graphs given one name share them), with whether the other
 * states are dimmed or hidden and the legend folded; not kept: the search,
 * the states chosen and the selection, which each visit starts without. Every value is
 * checked against the graph's style and its controls when read: one not
 * offered (a kind, colouring or kind of ring the style no longer has, a force
 * outside its slider, from an older version or written by hand) reads as
 * its default; the one kind of ring kept before ("folder") reads as it and
 * those outside it switched on, none as none. Kinds are kept as each one shown or not, so a kind the
 * style gains later is shown or not as the style says. */

import { useLocalStorage } from "@mantine/hooks";
import { useCallback, useMemo } from "react";

import { firstReading, type GraphReading, type GraphStyle } from "./model";
import type { Forces } from "./scene";

/** How far a local graph may reach, in lines: the first at first. */
export const DEPTHS = [1, 2, 3] as const;

/** Each force's slider: what it is called and the values it may take. */
export const FORCE_CONTROLS: { key: keyof Forces; label: string; min: number; max: number; step: number }[] = [
  { key: "repel", label: "Push apart", min: 10, max: 600, step: 10 },
  { key: "lineLength", label: "Line length", min: 10, max: 300, step: 5 },
  { key: "centre", label: "Pull to the middle", min: 0, max: 1, step: 0.05 },
  { key: "pullOfBigDots", label: "Pull of big dots", min: 0, max: 30, step: 1 },
  { key: "pullToRing", label: "Pull to its ring", min: 0, max: 1, step: 0.05 },
  { key: "pullToTier", label: "Pull to its tier", min: 0, max: 1, step: 0.05 },
  { key: "space", label: "Space between dots", min: 0, max: 40, step: 1 },
];

/** Where a graph's settings are kept, before its name. */
export const GRAPH_SETTINGS_KEY = "naavik.graphs";

export type GraphSettings = Pick<GraphReading, "kinds" | "colouring" | "hiddenGroups" | "rings" | "lone" | "allNames" | "tiers" | "forces"
  | "stateMode"> & {
  /** How far a local graph reaches: one of `DEPTHS`. */
  depth: number;
  /** The legend shows only its heading. */
  legendFolded: boolean;
};

/** The settings as kept: each of the style's kinds shown or not, the rest as they are. */
type KeptSettings = Omit<GraphSettings, "kinds"> & { kinds: Record<string, boolean> };

/** The settings before the reader chooses: the style's first reading, the first depth. */
export function defaultSettings(style: GraphStyle): GraphSettings {
  const { kinds, colouring, hiddenGroups, rings, lone, allNames, tiers, forces, stateMode } = firstReading(style);
  return { kinds, colouring, hiddenGroups, rings, lone, allNames, tiers, forces, stateMode, depth: DEPTHS[0], legendFolded: false };
}

/** `kept` read as settings for `style`: each value offered, else its default. */
function settingsOf(kept: unknown, style: GraphStyle): GraphSettings {
  const given = typeof kept === "object" && kept !== null ? kept as Record<string, unknown> : {};
  const defaults = defaultSettings(style);
  const shown = typeof given.kinds === "object" && given.kinds !== null ? given.kinds as Record<string, unknown> : {};
  const forces = typeof given.forces === "object" && given.forces !== null ? given.forces as Record<string, unknown> : {};
  const flag = (key: "lone" | "allNames" | "tiers" | "legendFolded") => (typeof given[key] === "boolean" ? given[key] : defaults[key]);
  return {
    kinds: Object.keys(style.kinds).filter((kind) => (typeof shown[kind] === "boolean" ? shown[kind] : defaults.kinds.includes(kind))),
    colouring: typeof given.colouring === "string" && Object.keys(style.colourings).includes(given.colouring) ? given.colouring : defaults.colouring,
    hiddenGroups: Array.isArray(given.hiddenGroups) && given.hiddenGroups.every((name) => typeof name === "string")
      ? given.hiddenGroups as string[] : defaults.hiddenGroups,
    rings: ringsOf(given, style) ?? defaults.rings,
    lone: flag("lone"),
    allNames: flag("allNames"),
    tiers: flag("tiers"),
    legendFolded: flag("legendFolded"),
    stateMode: given.stateMode === "dim" || given.stateMode === "hide" ? given.stateMode : defaults.stateMode,
    forces: Object.fromEntries(FORCE_CONTROLS.map(({ key, min, max }) => {
      const value = forces[key];
      return [key, typeof value === "number" && value >= min && value <= max ? value : defaults.forces[key]];
    })) as unknown as Forces,
    depth: (DEPTHS as readonly unknown[]).includes(given.depth) ? given.depth as number : defaults.depth,
  };
}

/** The kinds of ring switched on as `given` keeps them, each one the style has; else as kept before there were
 * kinds (one way of ringing: it and those outside it); else none known (undefined). */
function ringsOf(given: Record<string, unknown>, style: GraphStyle): string[] | undefined {
  const kinds = Object.keys(style.groupings ?? {});
  const kept: unknown = given.rings;
  if (Array.isArray(kept)) return kept.every((kind) => kinds.includes(kind)) ? kinds.filter((kind) => kept.includes(kind)) : undefined;
  if (given.grouping === null) return [];
  return typeof given.grouping === "string" && kinds.includes(given.grouping) ? kinds.slice(0, kinds.indexOf(given.grouping) + 1) : undefined;
}

function keptOf(settings: GraphSettings, style: GraphStyle): KeptSettings {
  return { ...settings, kinds: Object.fromEntries(Object.keys(style.kinds).map((kind) => [kind, settings.kinds.includes(kind)])) };
}

function parsed(text: string | undefined): unknown {
  try {
    return text === undefined ? {} : JSON.parse(text);
  } catch {
    return {};
  }
}

/** The settings of the graph named `name` drawn in `style`, a change to some of them, and every one put back to its
 * default. */
export function useGraphSettings(name: string, style: GraphStyle):
  [GraphSettings, (change: Partial<GraphSettings>) => void, () => void] {
  const [kept, setKept, forget] = useLocalStorage<unknown>({
    key: `${GRAPH_SETTINGS_KEY}.${name}`, defaultValue: {}, getInitialValueInEffect: false,
    serialize: (value) => JSON.stringify(value), deserialize: parsed,
  });
  const settings = useMemo(() => settingsOf(kept, style), [kept, style]);
  const change = useCallback((given: Partial<GraphSettings>) => setKept((now: unknown) => keptOf({ ...settingsOf(now, style), ...given }, style)),
    [setKept, style]);
  return [settings, change, forget];
}
