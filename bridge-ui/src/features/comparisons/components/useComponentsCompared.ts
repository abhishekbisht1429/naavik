/** The components of the sides compared, asked of the bridge (`/comparisons/components`) as the sides themselves
 * are (`/comparisons/sides`: the same sides, baseline and score), so the two answers speak of the same sides. */

import { useMemo } from "react";

import type { ApiError } from "../../../api/client";
import { useDomainPost } from "../../../api/hooks";
import type { Overview } from "../overview/overview";
import type { SidesAsked, SidesRead } from "../overview/sidesCompared";
import { sidesQuery } from "../sides";
import type { Compared } from "./compared";

export interface ComponentsRead {
  /** The answer for the sides read now (null: not read yet, or it cannot be). */
  compared: Compared | null;
  pending: boolean;
  error: ApiError | null;
}

export function useComponentsCompared(read: SidesRead, asked: Pick<SidesAsked, "baseline">, overview: Overview | null): ComponentsRead {
  const outcome = overview?.outcome;
  const body = useMemo(() => sidesQuery(read.picked, asked.baseline, outcome), [read.picked, asked.baseline, outcome]);
  const query = useDomainPost("/api/v1/comparisons/components", body);
  const names = read.answer.sides.map((side) => side.name);
  // The answer for these sides (not one kept while the next is read).
  const compared = query.data && query.data.sides.length === names.length && query.data.sides.every((name, index) => name === names[index])
    ? query.data : null;
  return { compared, pending: !compared && !query.error, error: compared ? null : query.error };
}
