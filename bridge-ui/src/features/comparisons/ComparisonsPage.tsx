/** Experiments compared: the launches, experiments and graph tags picked (kept in the address), overviewed as a
 * mission's launches are (`ExperimentsOverview`): their configurations as a tree or on the ring, each scored; two or
 * more sides compared on it. (The page once had more to look at them through, a lens each: their sessions'
 * outcomes, their configs, what their runs recorded and what they cost. The address may still name one: it is the
 * overview whatever it names.) */

import { Group, MultiSelect, Stack, Text, Title } from "@mantine/core";
import { type RefObject, useMemo, useRef } from "react";

import { useDomain, usePaged } from "../../api/hooks";
import { InMission } from "./overview/InMission";
import { ExperimentsOverview } from "./overview/MissionOverview";
import { type ComparisonSearch, comparisonSearch, hasSources, targetsOf } from "./search";
import { pickedSides, wholeSides, withWhole } from "./sides";

/** Which of a mission's experiments to compare; none picked: all. */
function Experiments({ mission, search, onSearch }: { mission: string } & Searched) {
  const status = useDomain("/api/v1/missions/{mission}", { params: { path: { mission } } });
  const chosen = search.experiment ?? [];
  const mine = chosen.filter((name) => name.startsWith(`${mission}/`)).map((name) => name.slice(mission.length + 1));
  const names = [...new Set([...mine, ...(status.data?.experiments ?? []).map((item) => item.name)])];
  return (
    <Stack gap={4}>
      <MultiSelect
        label={`Experiments of ${mission}`}
        placeholder={mine.length ? undefined : "all of them"}
        error={status.error ? `Could not read experiments: ${status.error.message}` : undefined}
        data={names}
        value={mine}
        onChange={(picked) =>
          onSearch(
            comparisonSearch({
              ...search,
              experiment: [...chosen.filter((name) => !name.startsWith(`${mission}/`)), ...picked.map((name) => `${mission}/${name}`)],
            }),
          )
        }
        searchable
        clearable
        miw={240}
      />
      {/* Up to the mission it is a launch of: its overview, on the first run picked of it. */}
      <InMission launch={mission} experiment={mine[0]} />
    </Stack>
  );
}

/** The checkout's graph tags: the experiments each selects are compared, of whatever launches. Where the address
 * says the sides outright, the tags among them: one picked here is a side more, one taken out is a side less. */
function Tags({ search, onSearch }: Searched) {
  const tags = useDomain("/api/v1/tags", {}, { refetchOnWindowFocus: false });
  const picked = search.sides ? wholeSides(search.sides, "tag") : search.tag ?? [];
  const names = [...new Set([...picked, ...(tags.data?.items ?? []).map((tag) => tag.name)])];
  if (!names.length) return null;
  return (
    <MultiSelect
      label="Tags"
      placeholder={picked.length ? undefined : "the experiments a tag selects"}
      data={names}
      value={picked}
      onChange={(tag) => onSearch(comparisonSearch(search.sides ? { ...search, sides: withWhole(search.sides, "tag", tag) } : { ...search, tag }))}
      searchable
      clearable
      miw={220}
    />
  );
}

function Sources({ search, onSearch, launchesRef }: Searched & {
  /** The launches' picker, for what brings the reader to it ("Compare this analysis with…"). */
  launchesRef: RefObject<HTMLInputElement | null>;
}) {
  const missions = usePaged("/api/v1/missions", {});
  // Where the address says the sides outright, the whole launches among them: one picked here is a side more.
  const launches = search.sides ? wholeSides(search.sides, "launch") : search.mission;
  // What is picked stays offered, though it is not on the lists' first pages.
  const missionIds = [...new Set([...launches, ...missions.items.map((item) => item.mission)])];
  return (
    <Group align="flex-end" wrap="wrap">
      {search.run.length === 0 && <Tags search={search} onSearch={onSearch} />}
      <MultiSelect
        ref={launchesRef}
        label="Launches"
        placeholder={launches.length ? undefined : "pick launches"}
        data={missionIds}
        value={launches}
        onChange={(mission) => onSearch(comparisonSearch(search.sides ? { ...search, sides: withWhole(search.sides, "launch", mission) } : { ...search, mission }))}
        searchable
        clearable
        miw={280}
      />
      {/* Runs named in the address can be taken out; experiments are picked without them. */}
      {search.run.length > 0 ? (
        <MultiSelect
          label="Run records"
          data={search.run}
          value={search.run}
          onChange={(run) => onSearch({ ...search, run })}
          clearable
          miw={240}
        />
      ) : (
        search.mission.map((mission) => <Experiments key={mission} mission={mission} search={search} onSearch={onSearch} />)
      )}
    </Group>
  );
}

type Searched = { search: ComparisonSearch; onSearch: (search: ComparisonSearch) => void };
/** Brings the reader to the page's pickers, to pick more to compare. */
type PickingMore = { onPickMore: () => void };

/** The experiments picked as a mission's launches are overviewed: their configurations on the ring or as a tree,
 * each scored, the best and the way to it, what each setting does. Two or more sides (those the address says
 * outright; else each launch, each tag; a side split: each of its configurations) are compared on that ring: each
 * side in its colour, read against the baseline. The baseline and the sides split are kept in the address; a side
 * said outright is taken out of it there. */
function OverviewLens({ search, onSearch, onPickMore }: Searched & PickingMore) {
  const named = JSON.stringify(targetsOf(search));
  const of = useMemo(() => ({ targets: JSON.parse(named) as string[] }), [named]);
  const said = search.sides;
  const sides = {
    sides: pickedSides(search), baseline: search.baseline, split: search.split ?? [],
    onChange: (change: { baseline?: string; split?: string[] }) => onSearch(comparisonSearch({ ...search, ...change })),
    onPickMore,
    ...(said ? { onRemove: (name: string) => onSearch(comparisonSearch({ ...search, sides: said.filter((side) => side.name !== name) })) } : {}),
  };
  return <ExperimentsOverview of={of} name="compared" sidesAsked={sides} />;
}

export function ComparisonsPage({ search, onSearch }: { search: ComparisonSearch; onSearch: (search: ComparisonSearch) => void }) {
  const launchesRef = useRef<HTMLInputElement>(null);
  // To the launches' picker, opened: where one more is picked to compare.
  const pickMore = () => {
    launchesRef.current?.scrollIntoView?.({ block: "center" });
    launchesRef.current?.focus();
  };
  return (
    <Stack>
      <Title order={3}>Comparisons</Title>
      <Sources search={search} onSearch={onSearch} launchesRef={launchesRef} />
      {targetsOf(search).length > 0 ? (
        <OverviewLens search={search} onSearch={onSearch} onPickMore={pickMore} />
      ) : (
        <Text size="sm" c="dimmed">
          {hasSources(search) ? "Recorded runs alone have no overview: pick launches or tags to compare." : "Pick launches or tags to compare."}
        </Text>
      )}
    </Stack>
  );
}
