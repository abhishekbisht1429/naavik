/** Runs against runs in an overview (the Comparisons page's): the sides picked asked of the bridge
 * (`/comparisons/sides`, scored as the ring is; in the request's body where they are too long for its address), a
 * side split asked again as a side per configuration, and what
 * the answer comes to here: each side's name and colour, the side whose reading against the baseline is shown,
 * and what the ring draws of them (`RingSides`). Where nothing picked has a run to draw (no overview), the sides
 * are read all the same, without the ring. */

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import type { ApiError } from "../../../api/client";
import { post, useBridge, useDomain } from "../../../api/hooks";
import { plural } from "../../missions/describe";
import { pairsOnRing, type PickedSide, type Sides, sidesAskedLong, sidesOnRing, sidesQuery, splitSides } from "../sides";
import { nodeName } from "../sidesSay";
import { type Overview, scoreFormat, type Verdict, verdictSays } from "./overview";
import { type RingSides, sideColour } from "./RingGraph";

/** What the Comparisons page asks the overview to compare: the sides picked, the baseline and the sides split (as
 * its address keeps them), and how either is changed. */
export interface SidesAsked {
  sides: readonly PickedSide[];
  baseline?: string;
  split: readonly string[];
  onChange: (change: { baseline?: string; split?: string[] }) => void;
  /** Brings the reader to where more is picked to compare (the page's pickers). */
  onPickMore?: () => void;
  /** Takes a side out, by its name: given where the sides are said outright in the address (launches and tags
   * picked are taken out where they are picked). */
  onRemove?: (side: string) => void;
}

/** The sides as the bridge read them, and how the page names them. */
export interface SidesRead {
  answer: Sides;
  /** Each side as picked, in the answer's order. */
  picked: readonly PickedSide[];
  /** Each side's name as the page says it (a launch by its number, a tag by its name, a part of a side split by its
   * configuration's name on the ring), and its colour. */
  labels: readonly string[];
  colours: readonly string[];
  /** The side whose reading against the baseline is shown (the baseline itself only when it is the only one). */
  focus: number;
  /** A cell's configuration on the ring (its place there; undefined: the ring does not draw it), and its name. */
  dotOf: (cell: number) => number | undefined;
  cellName: (cell: number) => string;
  /** The names a verdict between two cells says its better one by: the two sides' where both are of one
   * configuration, else the two configurations'. */
  pairNames: (base: number, side: number) => string[];
  /** A cell's score, as a line says it. */
  scoreSays: (cell: number) => string;
  format: (value: number) => string;
  /** The settings at these places among the answer's `facts`, named. */
  settings: (facts: readonly number[]) => string;
  /** What scores them (null: nothing does). */
  tag: string | null;
  /** A graph node as a sentence names it: a launch by its number here, a file by its path. */
  nodeSays: (node: string) => string;
}

export interface SidesCompared {
  /** Sides are compared: two or more (known from what is picked: before the bridge answers). */
  on: boolean;
  read: SidesRead | null;
  /** The bridge has not answered yet; or could not (`error`). */
  pending: boolean;
  error: ApiError | null;
  /** The sides as asked (split ones taken apart). */
  picked: readonly PickedSide[];
  /** The one side picked, when it has runs of several configurations: it can be split to compare them. */
  splittable: { side: PickedSide; configurations: number } | null;
  /** What the ring draws of them (undefined: nothing). */
  ring: RingSides | undefined;
  onFocus: (side: string) => void;
}

const NONE: readonly never[] = [];

/** The sides asked of the bridge (`query`: `sidesQuery`), when `enabled`: in the request's address, or in its body
 * where they are too long for one (`sidesAskedLong`). The answer is the same; the last one stays while the next is
 * read, and a request a newer one replaces is aborted. */
function useSidesAsked(query: ReturnType<typeof sidesQuery>, enabled: boolean) {
  const { client } = useBridge();
  const long = sidesAskedLong(query);
  const options = { refetchOnWindowFocus: false, placeholderData: keepPreviousData } as const;
  const inAddress = useDomain(SIDES, { params: { query } }, { ...options, enabled: enabled && !long });
  const inBody = useQuery<Sides, ApiError>({
    queryKey: [SIDES, "post", query], queryFn: ({ signal }) => post(client, SIDES, { body: query, signal }), ...options, enabled: enabled && long,
  });
  return long ? inBody : inAddress;
}

const SIDES = "/api/v1/comparisons/sides";

/** `overview`: the ring's (null: none is drawn: the sides are scored as the bridge chooses, and no configuration
 * has a name or a place on a ring). */
export function useSidesCompared(asked: SidesAsked | undefined, overview: Overview | null, names: readonly string[],
  launchNumbers: ReadonlyMap<string, number>): SidesCompared {
  const signature = JSON.stringify([asked?.sides ?? NONE, asked?.split ?? NONE]);
  const base = useMemo(() => asked?.sides ?? NONE, [signature]); // eslint-disable-line react-hooks/exhaustive-deps
  const taken = useMemo(() => asked?.split ?? NONE, [signature]); // eslint-disable-line react-hooks/exhaustive-deps
  // Scored as the ring is by its runs' own outcome (an analysis scores no side).
  const outcome = overview?.outcome;
  const whole = useSidesAsked(sidesQuery(base, asked?.baseline, outcome), base.length > 0);
  const picked = useMemo(() => splitSides(base, taken, whole.data), [base, taken, whole.data]);
  const apart = picked.length !== base.length;
  const parts = useSidesAsked(sidesQuery(picked, asked?.baseline, outcome), apart);
  const asking = apart ? parts : whole;
  const [focused, onFocus] = useState<string | null>(null);

  const on = picked.length > 1;
  // The answer for what is picked now (not one kept while the next is read).
  const answer = on && asking.data && asking.data.sides.length === picked.length
    && asking.data.sides.every((side, index) => side.name === picked[index]!.name) ? asking.data : null;
  const read = useMemo(() => (answer ? sidesRead(answer, picked, overview, names, launchNumbers, focused) : null),
    [answer, picked, overview, names, launchNumbers, focused]);
  const ring = useMemo(() => (read && overview ? ringSides(read, overview) : undefined), [read, overview]);
  const one = base.length === 1 && !apart ? whole.data?.sides.find((side) => side.name === base[0]!.name) : undefined;
  return {
    on, read, ring, picked, onFocus,
    pending: on && !answer && !asking.error, error: on ? asking.error : null,
    splittable: one && one.cells.length > 1 ? { side: base[0]!, configurations: one.cells.length } : null,
  };
}

/** What a side picked is called before the ring names its configurations: a launch by its number, a tag by its
 * name, one said outright by the name it was given. */
function wholeLabel(side: PickedSide, launchNumbers: ReadonlyMap<string, number>): string {
  if ("tag" in side.picked) return side.picked.tag;
  if ("targets" in side.picked) return side.name;
  const number = launchNumbers.get(side.picked.launch);
  return number === undefined ? side.picked.launch : `#${number}`;
}

/** Each side's name on the page. Two that would be called the same are told apart: a part says what it is a part
 * of, a launch is called by its id. */
export function sideLabels(picked: readonly PickedSide[], keys: readonly string[], names: readonly string[],
  launchNumbers: ReadonlyMap<string, number>): string[] {
  const first = picked.map((side) => (side.part
    ? names[keys.indexOf(side.part.configuration)] ?? side.part.configuration.slice(0, 7) : wholeLabel(side, launchNumbers)));
  return first.map((label, index) => {
    const side = picked[index]!;
    if (first.indexOf(label) === first.lastIndexOf(label)) return label;
    return side.part ? `${label} of ${wholeLabel(side, launchNumbers)}` : "launch" in side.picked ? side.picked.launch : label;
  });
}

function sidesRead(answer: Sides, picked: readonly PickedSide[], overview: Overview | null, names: readonly string[],
  launchNumbers: ReadonlyMap<string, number>, focused: string | null): SidesRead {
  const keys = (overview?.configurations ?? []).map((configuration) => configuration.key);
  const labels = sideLabels(picked, keys, names, launchNumbers);
  const at = new Map(keys.map((key, index) => [key, index]));
  const dotOf = (cell: number) => at.get(answer.cells[cell]?.configuration ?? "");
  const cellName = (cell: number) => names[dotOf(cell) ?? -1] ?? (answer.cells[cell]?.configuration ?? "?").slice(0, 7);
  const sideOf = (cell: number) => answer.sides.findIndex((side) => side.cells.includes(cell));
  const format = scoreFormat(answer.cells.flatMap((cell) => (cell.score ? [cell.score.mean] : [])));
  const others = answer.sides.map((_, index) => index).filter((index) => index !== answer.baseline);
  const asked = answer.sides.findIndex((side) => side.name === focused);
  return {
    answer, picked, labels, colours: answer.sides.map((_, index) => sideColour(index)),
    focus: others.includes(asked) ? asked : others[0] ?? answer.baseline,
    dotOf, cellName, format, tag: answer.outcome?.tag ?? null,
    nodeSays: (node) => {
      const number = node.startsWith("launch:") ? launchNumbers.get(node.slice("launch:".length)) : undefined;
      return number === undefined ? nodeName(node) : `the launch #${number}`;
    },
    pairNames: (base, side) => {
      const said: string[] = [];
      const one = answer.cells[base]?.configuration === answer.cells[side]?.configuration;
      for (const cell of [base, side]) said[cell] = one ? labels[sideOf(cell)] ?? cellName(cell) : cellName(cell);
      return said;
    },
    scoreSays: (cell) => {
      const score = answer.cells[cell]?.score;
      if (!score) return "no score";
      return `${format(score.mean)}${score.std !== null && score.std !== undefined ? ` ±${format(score.std)}` : ""} over ${plural(score.n, "finished run")}`;
    },
    settings: (facts) => facts.map((fact) => answer.facts[fact]?.address ?? "?").join(", ") || "nothing",
  };
}

/** The runs of `cells`, as their curves are asked for and their lines are known: each by its launch and its name
 * there, and the cell it is of. */
export function cellRuns(answer: Pick<Sides, "cells">, cells: readonly number[]): { launch: string; name: string; configuration: number }[] {
  return cells.flatMap((cell) => (answer.cells[cell]?.experiments ?? []).map((experiment) => {
    const id = experiment.replace(/^experiment:/, "");
    const at = id.indexOf("/");
    return { launch: id.slice(0, at), name: id.slice(at + 1), configuration: cell };
  }));
}

/** A verdict between two cells as the page says it, its better one named as `pairNames` names it. */
export function pairSays(read: SidesRead, base: number, side: number, verdict: Verdict): string {
  return verdictSays(verdict, read.pairNames(base, side), read.format, read.tag ?? undefined);
}

function ringSides(read: SidesRead, overview: Overview): RingSides {
  const { answer, labels, colours, focus } = read;
  const keys = overview.configurations.map((configuration) => configuration.key);
  const of = sidesOnRing(answer, keys);
  const runs = new Map<string, string>();
  // Each run on the first side that has it: its own runs, and those of the configurations it is read by.
  answer.sides.forEach((side, index) => [...side.experiments, ...side.cells.flatMap((cell) => answer.cells[cell]?.experiments ?? [])].forEach((experiment) => {
    if (!runs.has(experiment)) runs.set(experiment, labels[index]!);
  }));
  return {
    sides: labels.map((name, index) => ({ name, colour: colours[index]! })),
    of,
    runs,
    pairs: pairsOnRing(answer, focus, keys).map((pair) => ({
      from: pair.from, to: pair.to, ahead: pair.ahead,
      says: `${labels[focus]} against ${labels[answer.baseline]}: ${pairSays(read, pair.base, pair.side, pair.verdict)}`,
    })),
    says: keys.map((key, dot) => of[dot]!.flatMap((side) => answer.sides[side]!.cells
      .filter((cell) => answer.cells[cell]?.configuration === key).map((cell) => `${labels[side]}: ${read.scoreSays(cell)}`))),
  };
}
