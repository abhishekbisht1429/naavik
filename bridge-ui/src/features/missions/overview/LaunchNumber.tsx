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

/** `launches` by their numbers, each a link, with commas between. */
export function LaunchNumbers({ launches, numbers }: { launches: readonly string[]; numbers: ReadonlyMap<string, number> }) {
  return (
    <>
      {launches.map((launch, at) => (
        <Fragment key={launch}>{at ? ", " : ""}<LaunchNumber launch={launch} number={numbers.get(launch)} /></Fragment>
      ))}
    </>
  );
}
