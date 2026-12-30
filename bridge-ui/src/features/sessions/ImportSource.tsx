/** The insert dialog's source of components of another run: a checkpoint, then the components of it to import
 * (`import_components.from`). The cards are what the checkpoint holds; while that is not known (a launch gives it, or
 * finds it on another host), the project's own resources, of which it must then hold the chosen ones. */

import { Alert, Badge, Group, ScrollArea, SimpleGrid, Stack, Text, TextInput } from "@mantine/core";
import { useMemo } from "react";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced } from "../../ui/debounce";
import { CATEGORY_COLOURS } from "../../ui/theme";
import { ChooseCheckpoint, ReferenceNote } from "../checkpoints/CheckpointPicker";
import type { CatalogComponent, CatalogQuery } from "../configs/catalog";
import { AskAtLaunch } from "../configs/Form";
import { SuffixField } from "../configs/InstanceName";
import { ASK_AT_LAUNCH } from "../configs/session";
import { ChoiceCard } from "./ChoiceCard";
import { componentNamed, freeImportSuffix, importable, importedName, importSuffixProblem, namedToImport } from "./imports";

/** What the session a component is imported into says of it. */
export interface Importing {
  /** Whose components a checkpoint's are read with. */
  query: CatalogQuery;
  /** The session's instances: their names are taken. */
  taken: ReadonlySet<string>;
  /** Its campaign: whose launches are offered first. */
  campaign?: string | null;
}

/** The import being chosen. */
export interface ImportChoice {
  checkpoint: string;
  /** In the order they were chosen. */
  components: string[];
  suffix: string;
}

export const NO_IMPORT: ImportChoice = { checkpoint: "", components: [], suffix: "" };

/** Why the components chosen cannot be imported under the suffix chosen; null: they can. */
const suffixProblemOf = (choice: ImportChoice, importing: Importing): string | null => {
  for (const name of choice.components) {
    const problem = importSuffixProblem(name, choice.suffix, importing.taken);
    if (problem) return choice.components.length > 1 && importing.taken.has(importedName(name, choice.suffix)) ? `${problem}: ${importedName(name, choice.suffix)}` : problem;
  }
  return null;
};

/** Whether `choice` says all an import needs. */
export function importReady(choice: ImportChoice, importing: Importing): boolean {
  return choice.checkpoint.trim() !== "" && choice.components.length > 0 && suffixProblemOf(choice, importing) === null;
}

/** What may be imported from a checkpoint. */
export interface Offered {
  components: Model<"ImportableComponentView">[];
  /** Read from the checkpoint; else the project's resources. */
  read: boolean;
  problem: string | null;
  loading: boolean;
}

/** What `checkpoint` offers to import (nothing for no checkpoint). */
export function useOffered(checkpoint: string, query: CatalogQuery, catalog: Iterable<CatalogComponent>): Offered {
  const settled = useDebounced(checkpoint.trim(), 300);
  const found = useDomain("/api/v1/session-imports/components", { params: { query: { ...query, checkpoint: settled } } },
    { enabled: settled !== "", retry: false });
  return useMemo(() => {
    const loading = settled !== checkpoint.trim() || (settled !== "" && found.isLoading);
    if (loading || settled === "") return { components: [], read: false, problem: null, loading };
    if (found.error) return { components: [], read: false, problem: found.error.message, loading };
    if (!found.data?.at_launch) return { components: namedToImport(found.data?.components ?? []), read: true, problem: found.data?.problem ?? null, loading };
    return { components: [...catalog].filter(importable).map(({ name }) => ({ name, brings: [], problem: null })), read: false, problem: null, loading };
  }, [checkpoint, settled, found.data, found.error, found.isLoading, catalog]);
}

/** The checkpoint to import from, and the components it offers, as cards: one or more of them chosen (`single`: one). */
export function ImportCards({ choice, onChoice, importing, offered, matches, summaryOf, single = false }: {
  choice: ImportChoice; onChoice: (choice: ImportChoice) => void; importing: Importing; offered: Offered; single?: boolean;
  /** Whether the search takes a card saying this. */
  matches: (text: string) => boolean;
  summaryOf: (component: string) => string | null | undefined;
}) {
  const take = (checkpoint: string) => onChoice({ ...NO_IMPORT, checkpoint });
  const toggle = (name: string) => {
    const others = choice.components.filter((item) => item !== name);
    const components = single ? [name] : others.length < choice.components.length ? others : [...others, name];
    // A suffix typed for these stays; one offered is offered again for what is chosen now.
    const typed = choice.suffix !== freeImportSuffix(choice.components, importing.taken);
    onChoice({ ...choice, components, suffix: typed ? choice.suffix : freeImportSuffix(components, importing.taken) });
  };
  const shown = offered.components.filter(({ name }) => matches(`${name} ${summaryOf(componentNamed(name)) ?? ""}`));
  const nothing = offered.loading ? "reading the checkpoint…"
    : choice.checkpoint.trim() === "" ? "Choose a checkpoint to see what it holds."
      : offered.problem ? null : offered.components.length > 0 ? "nothing matches" : "it holds nothing a session can import";
  return (
    <Stack gap="xs">
      <Stack gap={4}>
        <Group gap={4} wrap="nowrap" align="flex-end">
          <TextInput size="xs" ff="monospace" label="Checkpoint" style={{ flex: 1 }} value={choice.checkpoint}
            description="The checkpoint directory of the run to import from, or a launch's checkpoint"
            onChange={(event) => take(event.currentTarget.value)} />
          <AskAtLaunch address="the checkpoint" onAsk={() => take(ASK_AT_LAUNCH)} />
          <ChooseCheckpoint address="the import" current={choice.checkpoint} campaign={importing.campaign}
            onPick={([picked]) => picked && take(picked)} />
        </Group>
        <ReferenceNote text={choice.checkpoint} />
      </Stack>
      {offered.problem && <Alert color="orange" p="xs" title="Checkpoint unavailable">{offered.problem}</Alert>}
      {!offered.read && offered.components.length > 0 && (
        <Text size="xs" c="dimmed">What it holds is known at launch. These are the project's resources: the checkpoint
          given then must hold what you choose.</Text>
      )}
      {!single && offered.components.length > 1 && (
        <Text size="xs" c="dimmed">Choose one or more. What several of them use is imported once and shared.</Text>
      )}
      <ScrollArea.Autosize mah="42vh">
        <SimpleGrid cols={{ base: 2, md: 3, lg: 4 }} spacing="xs" aria-label="Components to import">
          {shown.map(({ name, brings }) => (
            <ChoiceCard key={name} label={name} name={name} summary={summaryOf(componentNamed(name))} category="resource"
              chosen={choice.components.includes(name)}
              badge={brings.length > 0 ? <Badge size="xs" variant="light" color="gray" tt="none">brings {brings.length} more</Badge> : undefined}
              onClick={() => toggle(name)} />
          ))}
        </SimpleGrid>
        {shown.length === 0 && nothing && <Text size="sm" c="dimmed" mt="sm">{nothing}</Text>}
      </ScrollArea.Autosize>
    </Stack>
  );
}

/** The components chosen to import: what comes with each, and what this session's are called. */
export function ImportChosen({ choice, onChoice, importing, offered, summaryOf }: {
  choice: ImportChoice; onChoice: (choice: ImportChoice) => void; importing: Importing; offered: Offered;
  summaryOf: (component: string) => string | null | undefined;
}) {
  const [first, ...more] = choice.components;
  if (first === undefined) return null;
  const several = more.length > 0;
  return (
    <>
      {choice.components.map((name) => {
        const found = offered.components.find((item) => item.name === name);
        const summary = summaryOf(componentNamed(name));
        return (
          <Stack key={name} gap={4}>
            <Text fw={700} ff="monospace" style={{ overflowWrap: "anywhere" }}>{name}</Text>
            {!several && <Group gap={4}><Badge size="xs" color={CATEGORY_COLOURS.resource}>resource</Badge></Group>}
            {summary && <Text size="sm" lineClamp={several ? 2 : undefined}>{summary}</Text>}
            {found && found.brings.length > 0 && <Text size="xs" c="dimmed">brings: {found.brings.join(", ")}</Text>}
            {found?.problem && <Alert color="orange" p="xs" title="Refused as it was wired">{found.problem}</Alert>}
          </Stack>
        );
      })}
      <SuffixField component={several ? "" : componentNamed(first)} suffix={choice.suffix} onSuffix={(suffix) => onChoice({ ...choice, suffix })}
        name={choice.components.map((name) => importedName(name, choice.suffix)).join(", ")} problem={suffixProblemOf(choice, importing)}
        placeholder="imported" help={several ? "An optional suffix for all of them tells this import from another (teacher); what they bring gets it too."
          : "An optional suffix tells this import from another of it (teacher); what it brings gets it too."} />
    </>
  );
}
