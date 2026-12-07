/** Starting a new analysis mission over a training mission's checkpoints:
 * the analysis session file to run (only analysis session files are
 * offered), then **Analyse picked** (the checkpoints `picks` names) and,
 * where offered, **Analyse when it ends** (each experiment's newest
 * checkpoint, chosen when its analysis starts). Both open the mission
 * builder on a draft; nothing is saved or launched here. */

import { Button, Select } from "@mantine/core";
import { useState } from "react";

import { useDomain } from "../../api/hooks";
import { ButtonLink } from "../../ui/links";
import { sessionFileChoices } from "../configs/sessionFiles";
import type { Picks } from "../missionFiles/draft";

/** How many checkpoints `picks` names. */
export function pickedCount(picks: Picks): number {
  return Object.values(picks).reduce((count, iterations) => count + iterations.length, 0);
}

export function AnalyseCheckpoints({ mission, picks, host, offerWhenItEnds = false }: {
  mission: string;
  picks: Picks;
  /** The hosts file's host the mission ran on (suggested for the analysis); null: unknown. */
  host: string | null;
  /** Also offer an analysis run after the whole mission ends. */
  offerWhenItEnds?: boolean;
}) {
  const [sessionFile, setSessionFile] = useState<string | null>(null);
  const sessions = useDomain("/api/v1/configs", {});
  const count = pickedCount(picks);
  const onHost = host ? { host } : {};
  return (
    <>
      <Select
        size="xs"
        label="Analyse with the session file"
        placeholder="an analysis session file"
        searchable
        nothingFoundMessage="no analysis session file in the repository"
        data={sessionFileChoices(sessions.data ?? [], "analysis")}
        value={sessionFile}
        onChange={setSessionFile}
        w={320}
      />
      {count > 0 && sessionFile ? (
        <ButtonLink to="/mission-files/new" search={{ from: sessionFile, analyse: mission, picks, ...onHost }} size="xs">
          Analyse picked ({count})
        </ButtonLink>
      ) : (
        <Button size="xs" disabled>
          Analyse picked ({count})
        </Button>
      )}
      {offerWhenItEnds && (sessionFile ? (
        <ButtonLink to="/mission-files/new" variant="light"
          search={{ from: sessionFile, analyse: mission, afterIt: true, ...onHost }} size="xs"
          title="An analysis that runs after this mission, on each experiment's newest checkpoint when it ends">
          Analyse when it ends
        </ButtonLink>
      ) : (
        <Button size="xs" variant="light" disabled>Analyse when it ends</Button>
      ))}
    </>
  );
}

/** The hosts file's host `mission` was launched with, from its receipt
 * (read here, not on the host); null while unknown. */
export function useLaunchedWithHost(mission: string): string | null {
  const found = useDomain("/api/v1/missions", { params: { query: { name: mission, limit: 50 } } }, { staleTime: 60_000 });
  return found.data?.items.find((item) => item.mission === mission)?.launched_with_host ?? null;
}
