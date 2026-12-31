/** The tree of launches' runs (`ExperimentTree`) with what is told of them (`useRunsTold`): the settings of the runs
 * they started from as columns. The tree itself reads nothing until its list of columns is opened. */

import type { ComponentProps } from "react";

import { ExperimentTree } from "./ExperimentTree";
import { useRunsTold } from "./runsTold";

export function RunsTree({ runs, ...tree }: Omit<ComponentProps<typeof ExperimentTree>, "offered">) {
  const told = useRunsTold(runs);
  return <ExperimentTree {...tree} runs={told.runs} offered={told.offered} />;
}
