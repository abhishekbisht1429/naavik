/** The curves of compared sessions: one chart per tag picked (kept in the
 * address; none picked: the first metrics reported), a line per session
 * and each seed group's band, refreshed while sessions run. */

import { MultiSelect, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useState } from "react";

import { useCurves } from "../../api/presentation";
import { useDebounced } from "../../ui/debounce";
import { CurvesFigure } from "../../ui/figures";
import { Loading } from "../../ui/Loading";
import { REFRESH_MS } from "../launches/LaunchesPage";
import { type ComparisonSearch, comparisonQuery } from "./search";
import type { Summary } from "./tables";

/** How many tags are drawn when none is picked. */
export const FIRST_CURVES = 4;

/** The tags drawn: those picked (kept in the address), else the first
 * metrics reported. */
export function tagsDrawn(summary: Summary, search: ComparisonSearch): string[] {
  return search.curve ?? summary.metrics.map((metric) => metric.tag).slice(0, FIRST_CURVES);
}

/** How long the range looked at stays the same before its detail is asked for. */
const SETTLED_MS = 400;

/** One tag's curves, kept up to date; zoomed into a long curve, the range
 * looked at is asked for in full detail and drawn in place of the reduced one. */
function TagCurves({ tag, search }: { tag: string; search: ComparisonSearch }) {
  const query = { ...comparisonQuery(search), quantity: tag };
  const curves = useCurves(query, { refetchInterval: REFRESH_MS });
  const [looked, setLooked] = useState<[number, number] | null>(null);
  const range = useDebounced(looked, SETTLED_MS);
  const reduced = (curves.data?.bucket_width ?? 1) > 1;
  const detail = useCurves(
    { ...query, first_iteration: Math.max(1, Math.floor(range?.[0] ?? 1)), last_iteration: Math.max(1, Math.ceil(range?.[1] ?? 1)) },
    { enabled: reduced && range !== null, refetchInterval: REFRESH_MS },
  );
  return (
    <Stack gap={4}>
      <Title order={6}>{tag}</Title>
      <Loading query={curves}>
        {(shown) => shown && (
          <CurvesFigure curves={shown} detail={reduced && range !== null ? detail.data ?? null : null} label={`${tag} curves`}
            onShown={(first, last) => setLooked([first, last])} />
        )}
      </Loading>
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
          {shown.map((tag) => <TagCurves key={tag} tag={tag} search={search} />)}
        </SimpleGrid>
      )}
    </Stack>
  );
}
