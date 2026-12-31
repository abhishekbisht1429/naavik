/** A launch that ran elsewhere, to fetch: its button, its id beneath. */

import { Link } from "@tanstack/react-router";

import { launchPage } from "../../home/pages";
import { FetchMetrics } from "../FetchMetrics";
import "./overview.css";

/** Fetch one launch's metrics, followed in place (the button becomes its progress): `Fetch #2`, its id beneath. */
export function FetchLaunch({ launch, number }: { launch: string; number: number | undefined }) {
  return (
    <div className="mo-fetch">
      <FetchMetrics mission={launch} label={`Fetch #${number ?? "?"}`} inPlace size="xs" />
      <Link className="mo-dim mo-mono mo-named" {...launchPage(launch)} title={`Open its page: ${launch}`}>{launch}</Link>
    </div>
  );
}
