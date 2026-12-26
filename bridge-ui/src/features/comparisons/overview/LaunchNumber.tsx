/** A launch said by its number in the mission ("#3"), a link to its page. */

import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { launchPage } from "../../home/pages";

export function LaunchNumber({ launch, number }: { launch: string; number: number | undefined }) {
  const said = `#${number ?? "?"}`;
  return (
    <Link className="mo-named" {...launchPage(launch)} title={`Open launch ${said}'s page: ${launch}`} aria-label={`Launch ${said}'s page`}>
      {said}
    </Link>
  );
}

/** How many launches are named in a line before the rest are counted ("+12 more"). */
const NAMED = 8;

/** `launches` by their numbers, each a link, with commas between; past the first few, how many more (their numbers
 * its tooltip), so a mission of many launches keeps one short line. */
export function LaunchNumbers({ launches, numbers }: { launches: readonly string[]; numbers: ReadonlyMap<string, number> }) {
  const named = launches.length > NAMED + 1 ? launches.slice(0, NAMED) : launches;
  const rest = launches.slice(named.length);
  return (
    <>
      {named.map((launch, at) => (
        <Fragment key={launch}>{at ? ", " : ""}<LaunchNumber launch={launch} number={numbers.get(launch)} /></Fragment>
      ))}
      {rest.length > 0 && (
        <>, <span title={rest.map((launch) => `#${numbers.get(launch) ?? "?"}`).join(", ")}>+{rest.length} more</span></>
      )}
    </>
  );
}
