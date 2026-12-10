/** The curves of compared sessions: one chart per tag picked (kept in the
 * address; none picked: the first metrics reported), a line per session
 * and each seed group's band, refreshed while sessions run. */

import { MultiSelect, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useCurves, useCurvesShown } from "../../api/presentation";
import { CurvesFigure, useFigurePreferences } from "../../ui/figures";
import { Loading } from "../../ui/Loading";
import { type ComparisonSearch, comparisonQuery } from "./search";
import type { Summary } from "./tables";

/** How many tags are drawn when none is picked. */
export const FIRST_CURVES = 4;

/** The tags drawn: those picked (kept in the address), else the first
 * metrics reported. */
export function tagsDrawn(summary: Summary, search: ComparisonSearch): string[] {
  return search.curve ?? summary.metrics.map((metric) => metric.tag).slice(0, FIRST_CURVES);
}

/** One tag's curves, kept up to date; zoomed into a long curve, the range
 * looked at is asked for in full detail and drawn in place of the reduced one. */
function TagCurves({ tag, search }: { tag: string; search: ComparisonSearch }) {
  const [{ pointsPerLine, comparedEveryMs }] = useFigurePreferences();
  const query = { ...comparisonQuery(search), quantity: tag, max_points: pointsPerLine };
  const curves = useCurves(query, { refetchInterval: comparedEveryMs ?? false });
  const shown = useCurvesShown(curves.data);
  const detail = useCurves({ ...query, ...shown.detail }, { enabled: shown.detail !== null, refetchInterval: comparedEveryMs ?? false, gcTime: 0 });
  return (
    <Stack gap={4}>
      <Title order={6}>{tag}</Title>
      <Loading query={curves}>
        {(drawn) => drawn && (
          <CurvesFigure curves={drawn} detail={shown.detail !== null ? detail.data ?? null : null} label={`${tag} curves`}
            onShown={shown.onShown} />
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
