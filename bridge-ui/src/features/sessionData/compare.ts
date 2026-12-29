/** Two experiments' recorded data compared: which two are marked, and what
 * both recorded. (The comparison itself is the bridge's.) */

import { recordedNames, type DataSaved } from "./views";

/** An experiment of a mission. */
export interface ExperimentRef {
  mission: string;
  experiment: string;
}

const sameRef = (one: ExperimentRef, other: ExperimentRef) => one.mission === other.mission && one.experiment === other.experiment;

/** The experiments marked for comparison after marking (or unmarking)
 * `ref`: at most two, A then B; a third mark replaces B. */
export function toggledMark(marked: ExperimentRef[], ref: ExperimentRef): ExperimentRef[] {
  if (marked.some((other) => sameRef(other, ref))) return marked.filter((other) => !sameRef(other, ref));
  return marked.length < 2 ? [...marked, ref] : [marked[0]!, ref];
}

/** Which of A and B `ref` is marked as, if either. */
export function markOf(marked: ExperimentRef[], ref: ExperimentRef): "A" | "B" | null {
  const index = marked.findIndex((other) => sameRef(other, ref));
  return index === 0 ? "A" : index === 1 ? "B" : null;
}

/** The names both recorded, in A's order, and those only one did. */
export function sharedNames(a: DataSaved[], b: DataSaved[]): { shared: string[]; onlyA: string[]; onlyB: string[] } {
  const namesA = recordedNames(a).map((entry) => entry.name);
  const namesB = new Set(recordedNames(b).map((entry) => entry.name));
  return {
    shared: namesA.filter((name) => namesB.has(name)),
    onlyA: namesA.filter((name) => !namesB.has(name)),
    onlyB: [...namesB].filter((name) => !namesA.includes(name)),
  };
}

/** `name`'s file at each iteration both recorded it, oldest first: [A's, B's]. */
export function sharedFiles(a: DataSaved[], b: DataSaved[], name: string): [DataSaved, DataSaved][] {
  const filesOf = (saved: DataSaved[]) => recordedNames(saved).find((entry) => entry.name === name)?.files ?? [];
  const byIteration = new Map(filesOf(b).map((file) => [file.iteration, file]));
  return filesOf(a).flatMap((file) => {
    const other = byIteration.get(file.iteration);
    return other ? [[file, other] as [DataSaved, DataSaved]] : [];
  });
}
