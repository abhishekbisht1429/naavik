/** A graph's settings, as the reader set them in this browser: the kinds
 * shown, how dots are coloured and the colour groups hidden, the rings,
 * every name, tiers (and where the reader put dots and rings round their
 * circles), lone dots, the forces and how far a local graph reaches. Kept in local storage under `naavik.graphs.<name>`, a name each
 * graph is given (graphs given one name share them), with the states hidden
 * and the legend folded; not kept: the search,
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
import type { Forces, KeptTurns } from "./scene";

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

export type GraphSettings = Pick<GraphReading, "kinds" | "colouring" | "hiddenGroups" | "rings" | "lone" | "allNames" | "tiers"
  | "forces" | "hiddenStates" | "kept"> & {
  /** How far a local graph reaches: one of `DEPTHS`. */
  depth: number;
  /** The legend shows only its heading. */
  legendFolded: boolean;
};

/** The settings as kept: each of the style's kinds shown or not, the rest as they are. */
type KeptSettings = Omit<GraphSettings, "kinds"> & { kinds: Record<string, boolean> };

/** The settings before the reader chooses: the style's first reading, the first depth. */
export function defaultSettings(style: GraphStyle): GraphSettings {
  const { kinds, colouring, hiddenGroups, rings, lone, allNames, tiers, forces, hiddenStates, kept } = firstReading(style);
  return { kinds, colouring, hiddenGroups, rings, lone, allNames, tiers, forces, hiddenStates, kept, depth: DEPTHS[0],
    legendFolded: false };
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
    hiddenStates: hiddenStatesOf(given, style) ?? defaults.hiddenStates,
    forces: Object.fromEntries(FORCE_CONTROLS.map(({ key, min, max }) => {
      const value = forces[key];
      return [key, typeof value === "number" && value >= min && value <= max ? value : defaults.forces[key]];
    })) as unknown as Forces,
    depth: (DEPTHS as readonly unknown[]).includes(given.depth) ? given.depth as number : defaults.depth,
    kept: keptTurnsOf(given.kept) ?? defaults.kept,
  };
}

/** Where the reader put dots and rings round their circles as `given` keeps them: each a finite turn; else none
 * known (undefined). */
function keptTurnsOf(given: unknown): KeptTurns | undefined {
  if (typeof given !== "object" || given === null) return undefined;
  const turns = (of: unknown) => (typeof of === "object" && of !== null
    ? Object.fromEntries(Object.entries(of).filter(([, turn]) => typeof turn === "number" && Number.isFinite(turn))) as Record<string, number>
    : {});
  const { dots, rings } = given as Record<string, unknown>;
  return { dots: turns(dots), rings: turns(rings) };
}

/** The groups of states hidden as `given` keeps them, each one the style has; else none known (undefined). */
function hiddenStatesOf(given: Record<string, unknown>, style: GraphStyle): string[] | undefined {
  const names = (style.states?.groups ?? []).map((group) => group.name);
  const kept: unknown = given.hiddenStates;
  return Array.isArray(kept) && kept.every((name) => names.includes(name)) ? names.filter((name) => kept.includes(name)) : undefined;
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

/** What is kept under `key` as stored now, else `now`: read again at each change, so that two hooks keeping one
 * graph's settings never write over what the other has just changed before it has heard of it. */
function keptNow(key: string, now: unknown): unknown {
  try {
    const text = window.localStorage.getItem(key);
    return text === null ? now : parsed(text);
  } catch {
    return now;
  }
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
/** The groups of states hidden as kept under `name`, and a change of them alone: what a graph hiding what another
 * hides reads and writes (the map hides what Home hides), the other's other settings untouched. */
export function useHiddenStates(name: string, style: GraphStyle): [string[], (hidden: string[]) => void] {
  const [kept, setKept] = useLocalStorage<unknown>({
    key: `${GRAPH_SETTINGS_KEY}.${name}`, defaultValue: {}, getInitialValueInEffect: false,
    serialize: (value) => JSON.stringify(value), deserialize: parsed,
  });
  const hidden = useMemo(() => settingsOf(kept, style).hiddenStates, [kept, style]);
  const key = `${GRAPH_SETTINGS_KEY}.${name}`;
  const change = useCallback((given: string[]) => setKept((now: unknown) => {
    const stored = keptNow(key, now);
    return { ...(typeof stored === "object" && stored !== null ? stored : {}), hiddenStates: given };
  }), [setKept, key]);
  return [hidden, change];
}

export function useGraphSettings(name: string, style: GraphStyle):
  [GraphSettings, (change: Partial<GraphSettings>) => void, () => void] {
  const [kept, setKept, forget] = useLocalStorage<unknown>({
    key: `${GRAPH_SETTINGS_KEY}.${name}`, defaultValue: {}, getInitialValueInEffect: false,
    serialize: (value) => JSON.stringify(value), deserialize: parsed,
  });
  const settings = useMemo(() => settingsOf(kept, style), [kept, style]);
  const key = `${GRAPH_SETTINGS_KEY}.${name}`;
  const change = useCallback((given: Partial<GraphSettings>) => setKept((now: unknown) =>
    keptOf({ ...settingsOf(keptNow(key, now), style), ...given }, style)), [setKept, style, key]);
  return [settings, change, forget];
}
