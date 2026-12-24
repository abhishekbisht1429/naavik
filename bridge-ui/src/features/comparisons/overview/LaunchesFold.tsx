/** A mission's launches as a list, folded under its history's timeline: a line that says how many there are and
 * how the newest is doing, and, unfolded, the list itself (the mission page's own: each launch's state, attempts,
 * host and file version). Whether it is open is kept while the page is; an address that names the list opens it. */

import { Paper } from "@mantine/core";
import { Fragment, type ReactNode, useEffect } from "react";

import { ago } from "../../../ui/format";
import { useKept } from "../../../ui/kept";
import { plural } from "../../missions/describe";
import type { Overview } from "./overview";
import { runStateColour, runStateCounts, runStateText } from "./runStates";

/** The launches of `overview` in a line: how many, and the newest one's number, how its runs stand and when it was
 * launched. */
export function launchesSaid(overview: Pick<Overview, "launches" | "experiments">, numbers: ReadonlyMap<string, number>): ReactNode {
  const newest = [...overview.launches].sort((a, b) => (b.created ?? "").localeCompare(a.created ?? ""))[0];
  if (!newest) return "No launches";
  const states = runStateCounts(overview.experiments.filter((experiment) => experiment.launch === newest.launch));
  const launched = ago(newest.created);
  return (
    <>
      {plural(overview.launches.length, "launch", "launches")} · newest #{numbers.get(newest.launch) ?? "?"}
      {states.length > 0 && ": "}
      {states.map(({ state, count }, index) => (
        <Fragment key={state}>{index ? ", " : ""}<span style={{ color: runStateColour(state) }}>{count} {runStateText(state)}</span></Fragment>
      ))}
      {launched && ` · launched ${launched}`}
    </>
  );
}

export function LaunchesFold({ keptBy, said, addressed = false, children }: {
  /** What its being open is kept by (the overview's own key). */
  keptBy: string;
  /** Its line: what the launches come to. */
  said: ReactNode;
  /** The page's address names the list: open. */
  addressed?: boolean;
  /** The list. */
  children: ReactNode;
}) {
  const [open, setOpen] = useKept<boolean>(`missionOverview:launchesList:${keptBy}`, addressed);
  useEffect(() => {
    if (addressed) setOpen(true);
  }, [addressed, setOpen]);
  return (
    <div className="mo-fold">
      <button type="button" className="mo-fold-line" aria-expanded={open} onClick={() => setOpen((now) => !now)}
        title="Every launch of the mission, in a list: its state, attempts, host and file version; two can be compared">
        <span><span aria-hidden>{open ? "▾" : "▸"}</span> {said}</span>
        <span className="mo-link">{open ? "hide the list" : "show the list"}</span>
      </button>
      {open && (
        // The list is the page's own (the app's theme, not the overview's neon): on a ground of that theme.
        <Paper component="section" aria-label="Launches" p="sm" radius="md" mt={8} style={{ color: "var(--mantine-color-text)" }}>
          {children}
        </Paper>
      )}
    </div>
  );
}
