/** Links to the results pages of an analysis mission's analyses: one per training launch they read (`#N`, as the
 * overview numbers its launches), each opened on the analysis launches that read it. */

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
  const pages = resultsPages(mission, trained ?? overview.launches.map((launch) => launch.launch), launches);
  if (!pages.length) return null;
  return (
    <span className="mo-dim" style={{ fontSize: 11 }} aria-label={`Results of ${fileShort(file)}`}>
      results{" "}
      {pages.map((page, index) => (
        <span key={page.training}>
          {index > 0 && " · "}
          <AnchorLink to="/launches/$launch/analysis/results" params={{ launch: page.training }} search={{ file, launches: page.launches }}
            size="xs" aria-label={`The results of ${fileShort(file)} for launch #${launchNumbers.get(page.training) ?? "?"}`}>
            #{launchNumbers.get(page.training) ?? "?"} ↗
          </AnchorLink>
        </span>
      ))}
    </span>
  );
}
