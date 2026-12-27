/** Mission files against mission files (the layout `plans`): the two plans lined up over the ring, as wide as the
 * page; the verdict beside the ring, as runs have. */

import type { LayoutParts } from "../overview/sidesLayouts";
import { SidesVerdict } from "../overview/SidesVerdict";
import { MissionFilesTree } from "./MissionFilesTree";
import { PlansLinedUp } from "./PlansLinedUp";

export const PLANS_LAYOUT: LayoutParts = { Above: PlansLinedUp, Beside: SidesVerdict };

/** Missions compared, as the page shows them: what their mission files say, as a tree, first; then the tree of
 * their launches' runs (split by the side, the launch and the run: a leaf is a run), the verdict beside it. */
export const MISSIONS_LAYOUT: LayoutParts = { Above: MissionFilesTree, Beside: SidesVerdict, splitBy: ["side", "launch", "run"] };
