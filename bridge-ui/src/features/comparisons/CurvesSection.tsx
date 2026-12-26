/** The curves of compared sessions: one chart per tag picked (kept in the
 * address; none picked: the first metrics reported), a line per session
 * and each seed group's band, refreshed while sessions run. */

import { MultiSelect, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import type { ComparisonSearch } from "./search";
import type { Summary } from "./tables";
import { TagCurves } from "./TagCurves";

/** How many tags are drawn when none is picked. */
export const FIRST_CURVES = 4;

/** The tags drawn: those picked (kept in the address), else the first
 * metrics reported. */
export function tagsDrawn(summary: Summary, search: ComparisonSearch): string[] {
  return search.curve ?? summary.metrics.map((metric) => metric.tag).slice(0, FIRST_CURVES);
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
        <SimpleGrid cols={{ base: 1, lg: 2 }}>
          {shown.map((tag) => (
            <Stack key={tag} gap={4}>
              <Title order={6}>{tag}</Title>
              <TagCurves tag={tag} search={search} label={`${tag} curves`} />
            </Stack>
          ))}
        </SimpleGrid>
      )}
    </Stack>
  );
}
