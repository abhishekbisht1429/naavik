/** Analyses of a training mission's checkpoints, drawn against the
 * training iteration each checkpoint was saved at: one chart per tag drawn
 * (the Curves section's), of one metric field picked here. Shown only when
 * the sessions compared analysed checkpoints at several iterations. */

import { SegmentedControl, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useState } from "react";

import { useDomain } from "../../api/hooks";
import { AcrossFigure } from "../../ui/figures";
import { Loading } from "../../ui/Loading";
import { REFRESH_MS } from "../launches/LaunchesPage";
import { comparesCheckpoints, defaultField, drawnHeader, fieldsDrawn, SOURCE_ITERATION } from "./acrossCheckpoints";
import { tagsDrawn } from "./CurvesSection";
import { type ComparisonSearch, comparisonQuery } from "./search";
import type { Summary } from "./tables";

/** One tag's value of each analysis against the iteration of the checkpoint it analysed. */
function TagAcross({ tag, field, best, title, search }: {
  tag: string; field: string; best: string | null; title: string; search: ComparisonSearch;
}) {
  const across = useDomain("/api/v1/presentation/across", {
    params: { query: { ...comparisonQuery(search), quantity: tag, x: SOURCE_ITERATION, field, ...(best ? { best } : {}) } },
  }, { enabled: field !== "best" || best !== null, refetchInterval: REFRESH_MS });
  return (
    <Stack gap={4}>
      <Title order={6}>{title}</Title>
      {field === "best" && best === null
        ? <Text size="sm" c="dimmed">no best of {tag}: it is reported without a direction</Text>
        : <Loading query={across}>{(shown) => <AcrossFigure across={shown} label={`${tag} across checkpoints`} />}</Loading>}
    </Stack>
  );
}

export function AcrossCheckpointsSection({ summary, search }: { summary: Summary; search: ComparisonSearch }) {
  const [picked, setPicked] = useState<string | null>(null);
  if (!comparesCheckpoints(summary)) return null;
  const field = picked !== null && fieldsDrawn(summary).includes(picked) ? picked : defaultField(summary);
  const tags = tagsDrawn(summary, search);
  return (
    <Stack aria-label="Across checkpoints">
      <Title order={5}>Across checkpoints</Title>
      <Text size="sm" c="dimmed">
        Each analysis's value against the training iteration of the checkpoint it analysed
        {summary.groups ? "; a seed group's mean, with a band of ± std" : ""}.
      </Text>
      <SegmentedControl
        aria-label="Value drawn"
        size="xs"
        w="fit-content"
        data={fieldsDrawn(summary).map((each) => ({ value: each, label: drawnHeader("", each, summary.last_n) }))}
        value={field}
        onChange={setPicked}
      />
      {tags.length === 0 ? (
        <Text size="sm" c="dimmed">
          no tag to draw
        </Text>
      ) : (
        <SimpleGrid cols={{ base: 1, lg: 2 }}>
          {tags.map((tag) => (
            <TagAcross key={tag} tag={tag} field={field} title={drawnHeader(tag, field, summary.last_n)}
              best={summary.metrics.find((metric) => metric.tag === tag)?.direction ?? null} search={search} />
          ))}
        </SimpleGrid>
      )}
    </Stack>
  );
}
