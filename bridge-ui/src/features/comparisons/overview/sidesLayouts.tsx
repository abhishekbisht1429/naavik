/** What each layout of sides compared shows (`layoutOf` names the layout from the bridge's answer): the parts it
 * puts round the ring for the side in focus against the baseline. Every layout has the frame (what is compared)
 * and the ring; a layout says what stands over the ring, what stands beside it, and what the ring lights. Adding
 * a layout is one entry here. */

import type { ReactNode } from "react";

import { FILES_LAYOUT } from "../components";
import type { Layout } from "../layoutOf";
import { PLANS_LAYOUT } from "../plans/plansLayout";
import { BeforeAndAfter } from "./BeforeAndAfter";
import { NotAlternatives } from "./NotAlternatives";
import type { Overview } from "./overview";
import type { SidesAsked, SidesRead } from "./sidesCompared";
import { SidesVerdict } from "./SidesVerdict";
import { sitsLit, WhereItSits } from "./WhereItSits";

/** What a layout's part is given. */
export interface LayoutProps {
  read: SidesRead;
  /** The ring's overview (null: nothing picked has a run to draw: there is no ring). */
  overview: Overview | null;
  /** The sides as asked, and how the page changes them. */
  asked: SidesAsked;
  /** Selects a configuration on the ring (by its place there). */
  onSelect: (configuration: number) => void;
  /** Folds the panels beside the ring to its side (given to the part beside it, where the control stands). */
  onFold?: () => void;
}

export interface LayoutParts {
  /** Over the ring, as wide as the page: the layout's own drawing (none: nothing there). */
  Above?: (props: LayoutProps) => ReactNode;
  /** Beside the ring, over the configuration selected (null: that one alone). */
  Beside: ((props: LayoutProps) => ReactNode) | null;
  /** The configurations the ring lights (by their places on it), the rest faint; none or null: all of them. */
  lit?: (read: SidesRead) => ReadonlySet<number> | null;
  /** What the tree is split by too until the reader chooses (so a leaf is a run of a launch of a side), and shown
   * first: the tree, not the ring. None: a leaf is a configuration, on the ring first. */
  splitBy?: readonly string[];
}

/** Missions compared: each side's launches, each launch's runs. */
const BY_RUN: readonly string[] = ["side", "launch", "run"];

/** Runs against runs: the verdict beside the ring, with what differs among the sides under it. */
const RUNS: LayoutParts = { Beside: SidesVerdict };

export const LAYOUT_PARTS: Record<Layout, LayoutParts> = {
  runs: RUNS,
  // The components the files hold, laid over each other, over the ring; the verdict beside it as with runs.
  files: FILES_LAYOUT,
  // The two plans as written, lined up, over the ring; the verdict beside it as with runs.
  plans: { ...PLANS_LAYOUT, splitBy: BY_RUN },
  // The part lit on the ring; beside it, the whole's configurations as bars with the part among them.
  where_it_sits: { Beside: WhereItSits, lit: sitsLit },
  // The relay over the ring; the verdict beside it as with runs, without the two's curves again.
  before_and_after: { Above: BeforeAndAfter, Beside: (props) => <SidesVerdict {...props} curves={false} /> },
  // How the two are joined and what does compare, over the ring; no verdict beside it.
  not_alternatives: { Above: NotAlternatives, Beside: null },
};
