/** What the runs of the experiments compared recorded beside their configs (`/comparisons/records`): the code,
 * the machine and the environment (the "code" lens), or what they cost (the "cost" lens); a column per group of the
 * same configuration, as the Config lens has them. A launch whose records are not here is offered to fetch. */

import { Alert, List, Stack, Text } from "@mantine/core";

import { useDomain } from "../../api/hooks";
import { Loading } from "../../ui/Loading";
import { NotFetched } from "./FetchMetrics";
import { lensColumns, lensFacts, type RecordFact, type Records, recordText, type LensColumn } from "./lenses";
import { type LensSection, LensTable } from "./LensTable";

const TITLES: Record<string, string> = { code: "code", where: "where", environment: "environment", devices: "devices", cost: "cost over every run" };

function sections(facts: readonly RecordFact[], columns: readonly LensColumn[]): LensSection[] {
  const found = new Map<string, LensSection>();
  for (const fact of facts) {
    const section = found.get(fact.group) ?? { title: TITLES[fact.group] ?? fact.group, rows: [] };
    section.rows.push({
      key: `${fact.group} ${fact.name}`,
      name: <Text size="sm" fw={fact.differs ? 700 : 400}>{fact.name}</Text>,
      cells: columns.map((column) => recordText(fact, column)),
    });
    found.set(fact.group, section);
  }
  return [...found.values()];
}

export function RecordsTable({ records, groups, lens }: { records: Records; groups: readonly (readonly string[])[]; lens: "code" | "cost" }) {
  const columns = lensColumns(records.experiments, groups);
  const facts = lensFacts(records, lens);
  const without = records.attempts.filter((count) => count === 0).length;
  return (
    <Stack>
      {records.not_here.length > 0 && <NotFetched missions={records.not_here} />}
      {records.problems.length > 0 && (
        <Alert color="yellow" title="Problems">
          <List size="sm" aria-label="Problems of the records">{records.problems.map((problem) => <List.Item key={problem}>{problem}</List.Item>)}</List>
        </Alert>
      )}
      {facts.length === 0 ? (
        <Text size="sm" c="dimmed">None of them has a run recorded here.</Text>
      ) : (
        <LensTable label={lens === "cost" ? "What they cost" : "Their code and environment"} columns={columns} sections={sections(facts, columns)} />
      )}
      {facts.length > 0 && without > 0 && (
        <Text size="xs" c="dimmed">{without} of {records.experiments.length} experiments have no run recorded here: they say nothing.</Text>
      )}
    </Stack>
  );
}

export function RecordsLens({ targets, lens }: { targets: readonly string[]; lens: "code" | "cost" }) {
  const query = { params: { query: { target: [...targets] } } };
  const records = useDomain("/api/v1/comparisons/records", query, { refetchOnWindowFocus: false });
  // Its columns are the Config lens's (the groups of the same configuration): drawn once those are known, an
  // experiment each when they cannot be.
  const config = useDomain("/api/v1/comparisons/config", query, { refetchOnWindowFocus: false });
  const settled = config.data !== undefined || config.error !== null;
  return (
    <Loading query={{ data: settled ? records.data : undefined, error: records.error }}>
      {(found) => <RecordsTable records={found} groups={config.data?.groups ?? []} lens={lens} />}
    </Loading>
  );
}
