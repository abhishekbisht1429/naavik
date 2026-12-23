/** What the experiments compared differ in, by what their configs mean (`/comparisons/config`, as `naavik compare`
 * prints it): the components not every one has, then each setting that differs under its component, a column per
 * group of the same configuration; each value with where it comes from, a default filled in said so; what comes
 * with a component not all have, and what all share, folded. */

import { Accordion, Alert, Code, List, Stack, Text } from "@mantine/core";

import { useDomain } from "../../api/hooks";
import { Loading } from "../../ui/Loading";
import { originText } from "../missions/overview/overview";
import { agreed, type ComparedFact, comparedText, type ConfigCompared, type LensColumn, lensColumns } from "./lenses";
import { type LensCell, type LensRow, type LensSection, LensTable } from "./LensTable";

/** What a column says of a fact: its experiments' value, and where it comes from when they agree on that too. */
function factCell(fact: ComparedFact, column: LensColumn): LensCell {
  const values = column.places.map((place) => fact.values[place]);
  const said = agreed(values.map(comparedText));
  const marks = agreed(values.map((value) => (!value?.present ? "" : value.default ? "default" : originText(value.origin))));
  const origin = values.find((value) => value?.origin)?.origin;
  return {
    ...said, mark: marks.varies.length || !marks.text ? undefined : marks.text,
    title: origin?.at ? `${origin.file ?? ""}${origin.file ? ": " : ""}${origin.at}` : undefined,
  };
}

function factRow(fact: ComparedFact, columns: readonly LensColumn[]): LensRow {
  return {
    key: fact.address, name: <Code title="As a mission file's override names it">{fact.path.join(".") || fact.address}</Code>,
    cells: columns.map((column) => factCell(fact, column)),
  };
}

/** `facts` under their components, in the order they come (the session's own entries under `session`). */
function byComponent(facts: readonly ComparedFact[], columns: readonly LensColumn[]): LensSection[] {
  const sections = new Map<string, LensRow[]>();
  for (const fact of facts) {
    const title = fact.component ?? "session";
    sections.set(title, [...(sections.get(title) ?? []), factRow(fact, columns)]);
  }
  return [...sections].map(([title, rows]) => ({ title, rows }));
}

export function ConfigTable({ found }: { found: ConfigCompared }) {
  const columns = lensColumns(found.experiments, found.groups ?? []);
  const apart = found.components.filter((component) => component.present.some((present) => !present));
  const components: LensSection[] = apart.length ? [{
    title: "components not every one has",
    rows: apart.map((component) => ({
      key: `component ${component.name}`,
      name: <Text size="sm"><Code>{component.name}</Code> <Text span size="xs" c="dimmed">{component.implementation}</Text></Text>,
      cells: columns.map((column) => agreed(column.places.map((place) => (component.present[place] ? "has it" : "—")))),
    })),
  }] : [];
  const within = found.within ?? [];
  return (
    <Stack>
      {found.problems.length > 0 && (
        <Alert color="yellow" title="Problems">
          <List size="sm" aria-label="Problems of the configs compared">{found.problems.map((problem) => <List.Item key={problem}>{problem}</List.Item>)}</List>
        </Alert>
      )}
      {!found.defaults_filled && (
        <Text size="sm" c="dimmed">Defaults could not be filled in: a value left out of a session shows as absent.</Text>
      )}
      {found.varying.length + apart.length === 0 ? (
        <Text size="sm" c="dimmed">Their configs differ in nothing{columns.length > 1 ? " they record" : ": one configuration"}.</Text>
      ) : (
        <LensTable label="What their configs differ in" columns={columns} sections={[...components, ...byComponent(found.varying, columns)]} />
      )}
      <Accordion variant="contained" multiple>
        {within.length > 0 && (
          <Accordion.Item value="within">
            <Accordion.Control>Comes with a component not every one has ({within.length})</Accordion.Control>
            <Accordion.Panel>
              <LensTable label="What comes with a component not every one has" columns={columns} sections={byComponent(within, columns)} />
            </Accordion.Panel>
          </Accordion.Item>
        )}
        <Accordion.Item value="shared">
          <Accordion.Control>Shared by every one ({found.shared.length})</Accordion.Control>
          <Accordion.Panel>
            <List size="xs" ff="monospace" aria-label="Shared settings">
              {found.shared.map((fact) => {
                const value = fact.values[0];
                return (
                  <List.Item key={fact.address}>
                    {fact.address} = {comparedText(value)}
                    <Text span size="xs" c="dimmed"> · {value?.default ? "default" : originText(value?.origin)}</Text>
                  </List.Item>
                );
              })}
            </List>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}

export function ConfigLens({ targets }: { targets: readonly string[] }) {
  const compared = useDomain("/api/v1/comparisons/config", { params: { query: { target: [...targets] } } }, { refetchOnWindowFocus: false });
  return <Loading query={compared}>{(found) => <ConfigTable found={found} />}</Loading>;
}
