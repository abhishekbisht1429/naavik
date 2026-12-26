/** Mission files against mission files (the layout `plans`): the two plans lined up over the ring, as wide as the
 * page; the verdict beside the ring, as runs have. */

import type { LayoutParts } from "../overview/sidesLayouts";
import { SidesVerdict } from "../overview/SidesVerdict";
import { PlansLinedUp } from "./PlansLinedUp";

export const PLANS_LAYOUT: LayoutParts = { Above: PlansLinedUp, Beside: SidesVerdict };
