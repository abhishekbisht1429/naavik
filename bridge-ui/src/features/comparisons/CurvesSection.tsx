/** The curves of compared sessions: one chart per tag picked (kept in the
 * address; none picked: the first metrics reported), a line per session
 * and each seed group's band, refreshed while sessions run. */

import { Alert, List, MultiSelect, SimpleGrid, Stack, Text, Title } from "@mantine/core";

import { useDomain } from "../../api/hooks";
import { useShownScheme } from "../../ui/appearance";
import { Chart } from "../../ui/Chart";
import { Loading } from "../../ui/Loading";
import { axisColor } from "../../ui/palette";
import { REFRESH_MS } from "../launches/LaunchesPage";
import { type Curves, tagChart } from "./curves";
import { type ComparisonSearch, comparisonQuery } from "./search";
import type { Summary } from "./tables";

/** How many tags are drawn when none is picked. */
export const FIRST_CURVES = 4;

/** The tags drawn: those picked (kept in the address), else the first
 * metrics reported. */
export function tagsDrawn(summary: Summary, search: ComparisonSearch): string[] {
  return search.curve ?? summary.metrics.map((metric) => metric.tag).slice(0, FIRST_CURVES);
}

function Charts({ curves, summary }: { curves: Curves; summary: Summary }) {
  const scheme = useShownScheme();
  const groupOf = Object.fromEntries(summary.sessions.map((session) => [session.session_id, session.group]));
  return (
    <Stack>
      {curves.problems.length > 0 && (
        <Alert color="yellow" title="Curves">
          <List size="sm" aria-label="Curve problems">
            {curves.problems.map((problem) => (
              <List.Item key={problem}>{problem}</List.Item>
            ))}
          </List>
        </Alert>
      )}
      <SimpleGrid cols={{ base: 1, lg: 2 }}>
        {curves.tags.map((tag) => {
          const chart = tagChart(curves, tag, groupOf, scheme);
          return (
            <Stack key={tag} gap={4}>
              <Title order={6}>{tag}</Title>
              <Chart data={chart.data} label={`${tag} curves`} axisColor={axisColor(scheme)} />
              {chart.notes.length > 0 && (
                <List size="xs" c="dimmed" aria-label={`${tag} notes`}>
                  {chart.notes.map((note) => (
                    <List.Item key={note}>{note}</List.Item>
                  ))}
                </List>
              )}
            </Stack>
          );
        })}
      </SimpleGrid>
    </Stack>
  );
}

export function CurvesSection({
  summary,
  search,
  onSearch,
}: {
  summary: Summary;
  search: ComparisonSearch;
  onSearch: (search: ComparisonSearch) => void;
}) {
  const tags = summary.metrics.map((metric) => metric.tag);
  const shown = tagsDrawn(summary, search);
  const curves = useDomain(
    "/api/v1/comparisons/curves",
    { params: { query: { ...comparisonQuery(search), curve: shown } } },
    { enabled: shown.length > 0, refetchInterval: REFRESH_MS },
  );
  return (
    <Stack>
      <Title order={5}>Curves</Title>
      <MultiSelect
        label="Tags drawn"
        data={[...new Set([...tags, ...shown])]}
        value={shown}
        onChange={(curve) => onSearch({ ...search, ...(curve.length ? { curve } : { curve: undefined }) })}
        searchable
        maw={560}
      />
      {shown.length === 0 ? (
        <Text size="sm" c="dimmed">
          no tag to draw
        </Text>
      ) : (
        <Loading query={curves}>{(data) => <Charts curves={data} summary={summary} />}</Loading>
      )}
    </Stack>
  );
}
