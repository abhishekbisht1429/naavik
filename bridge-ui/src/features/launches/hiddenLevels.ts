/** The columns of a tree a reader hid: a level (a setting the runs differ in) the tree is split by no more.
 * Remembered by the browser by the setting's name, not by the tree: a setting that says nothing of a result
 * (`num_workers`, `world_size`) is hidden once, in every launch's and every mission's tree, until shown again. */

import { useMemo } from "react";

import { useRemembered } from "../../ui/kept";
import { hiddenName, type TreeRuns, withoutHidden } from "./experimentTree";

/** What the hidden levels are remembered under. */
export const HIDDEN_LEVELS = "tree:hidden-levels";

export interface HiddenLevels {
  /** The tree's runs without the levels hidden. */
  runs: TreeRuns;
  /** The levels of this tree that are hidden (those its runs differ in). */
  hidden: readonly string[];
  hide: (level: string) => void;
  show: (level: string) => void;
}

export function useHiddenLevels(made: TreeRuns): HiddenLevels {
  const [names, setNames] = useRemembered<string[]>(HIDDEN_LEVELS, []);
  const shown = useMemo(() => withoutHidden(made, names), [made, names]);
  return {
    runs: shown.made,
    hidden: shown.left,
    hide: (level) => setNames((now) => [...now.filter((name) => name !== hiddenName(made, level)), hiddenName(made, level)]),
    show: (level) => setNames((now) => now.filter((name) => name !== hiddenName(made, level))),
  };
}
