/** Analyses of a training mission's checkpoints, drawn against the
 * training iteration each checkpoint was saved at: one chart per tag drawn
 * (the Curves section's), of one metric field picked here. Shown only when
 * the sessions compared analysed checkpoints at several iterations. */

import { List, SegmentedControl, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useState } from "react";

import { useShownScheme } from "../../ui/appearance";
import { Chart } from "../../ui/Chart";
import { axisColor } from "../../ui/palette";
import { checkpointsChart, comparesCheckpoints, defaultField } from "./acrossCheckpoints";
import { tagsDrawn } from "./CurvesSection";
import type { ComparisonSearch } from "./search";
import { fieldHeader, type Summary } from "./tables";

export function AcrossCheckpointsSection({ summary, search }: { summary: Summary; search: ComparisonSearch }) {
  const scheme = useShownScheme();
  const [picked, setPicked] = useState<string | null>(null);
  if (!comparesCheckpoints(summary)) return null;
  const field = picked !== null && summary.fields.includes(picked) ? picked : defaultField(summary);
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
        data={summary.fields.map((each) => ({ value: each, label: fieldHeader("", each, summary.last_n).trim() }))}
        value={field}
        onChange={setPicked}
      />
      {tags.length === 0 ? (
        <Text size="sm" c="dimmed">
          no tag to draw
        </Text>
      ) : (
        <SimpleGrid cols={{ base: 1, lg: 2 }}>
          {tags.map((tag) => {
            const chart = checkpointsChart(summary, tag, field, scheme);
            return (
              <Stack key={tag} gap={4}>
                <Title order={6}>{fieldHeader(tag, field, summary.last_n)}</Title>
                <Chart data={chart.data} label={`${tag} across checkpoints`} axisColor={axisColor(scheme)} xLabel="checkpoint iteration" markers />
                {chart.notes.length > 0 && (
                  <List size="xs" c="dimmed" aria-label={`${tag} across checkpoints notes`}>
                    {chart.notes.map((note) => (
                      <List.Item key={note}>{note}</List.Item>
                    ))}
                  </List>
                )}
              </Stack>
            );
          })}
        </SimpleGrid>
      )}
    </Stack>
  );
}
