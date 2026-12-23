/** Links to the results pages of an analysis mission's analyses: one per training launch they read (`#N`, as the
 * overview numbers its launches) and analysis session file they ran (a results page is of one; none known: every
 * one of those launches), each opened on the analysis launches that read it. */

import { AnchorLink } from "../../../ui/links";
import { resultsPages } from "./analyses";
import { fileShort, type Overview } from "./overview";

export function ResultsLinks({ overview, file, trained, launches, launchNumbers }: {
  overview: Overview; file: string; launchNumbers: ReadonlyMap<string, number>;
  /** The training launches whose results are linked (none given: every one of the overview's). */
  trained?: readonly string[];
  /** The analysis launches (none given: every one of `file`'s). */
  launches?: readonly string[];
}) {
  const mission = overview.analyses.find((each) => each.file === file);
  if (!mission) return null;
  const pages = resultsPages(mission, trained ?? overview.launches.map((launch) => launch.launch), launches)
    .flatMap((page) => (mission.files.length ? mission.files : [""]).map((ran) => ({ ...page, ran })));
  if (!pages.length) return null;
  return (
    <span className="mo-dim" style={{ fontSize: 11 }} aria-label={`Results of ${fileShort(file)}`}>
      results{" "}
      {pages.map((page, index) => (
        <span key={`${page.training} ${page.ran}`}>
          {index > 0 && " · "}
          <AnchorLink to="/launches/$launch/analysis/results" params={{ launch: page.training }} search={{ file: page.ran, launches: page.launches }}
            size="xs" aria-label={`The results of ${fileShort(file)}${mission.files.length > 1 ? ` with ${page.ran}` : ""} for launch #${launchNumbers.get(page.training) ?? "?"}`}>
            #{launchNumbers.get(page.training) ?? "?"}{mission.files.length > 1 ? ` ${fileShort(page.ran)}` : ""} ↗
          </AnchorLink>
        </span>
      ))}
    </span>
  );
}
