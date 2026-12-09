/** An experiment's recorded scalars drawn over iterations: one figure per
 * quantity (its own y axis, so a loss and a learning rate do not flatten
 * each other), read on the experiment's host and kept up to date while it
 * runs. Zoomed into a long curve, the range looked at is asked for in full
 * detail. */

import { SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useState } from "react";

import { useDomain } from "../../api/hooks";
import { type Curves, useExperimentCurves } from "../../api/presentation";
import { useDebounced } from "../../ui/debounce";
import { CurvesFigure } from "../../ui/figures";
import { Loading } from "../../ui/Loading";
import { REFRESH_MS } from "../launches/LaunchesPage";

/** How often a running experiment's curves are asked for what changed. */
export const LIVE_CURVES_MS = 3_000;
const SETTLED_MS = 400;
/** Recorded with the others, and drawn nowhere: it only counts optimizer steps. */
const NOT_DRAWN = new Set(["optimizer/completed_steps"]);

/** What a figure of the scalar `tag` is called: the optimizer's by what they are. */
export function metricTitle(tag: string, tags: string[]): string {
  if (tag === "optimizer/last_loss") return "Loss";
  if (tag === "optimizer/grad_norm") return "Grad norm";
  const group = /^optimizer\/lr\/group_(\d+)$/.exec(tag);
  if (!group) return tag;
  return tags.filter((other) => other.startsWith("optimizer/lr/group_")).length > 1 ? `Learning rate, group ${group[1]}` : "Learning rate";
}

function MetricCurve({ mission, experiment, tag, title, curves, active }: {
  mission: string; experiment: string; tag: string; title: string; curves: Curves; active: boolean;
}) {
  const [looked, setLooked] = useState<[number, number] | null>(null);
  const range = useDebounced(looked, SETTLED_MS);
  const reduced = curves.bucket_width > 1;
  const detail = useExperimentCurves({
    mission, experiment, quantity: [tag],
    first_iteration: Math.max(1, Math.floor(range?.[0] ?? 1)), last_iteration: Math.max(1, Math.ceil(range?.[1] ?? 1)),
  }, { enabled: reduced && range !== null, refetchInterval: active ? LIVE_CURVES_MS : false });
  return (
    <Stack gap={4} data-metric-chart={title}>
      <Title order={6}>{title}</Title>
      <CurvesFigure curves={curves} detail={reduced && range !== null ? detail.data?.[0] ?? null : null}
        label={`${title} over iterations`} onShown={(first, last) => setLooked([first, last])} />
    </Stack>
  );
}

export default function MetricCharts({ mission, experiment, active }: { mission: string; experiment: string; active: boolean }) {
  const recorded = useDomain("/api/v1/presentation/experiment/quantities", { params: { query: { mission, experiment } } },
    { refetchInterval: active ? REFRESH_MS : false });
  const tags = (recorded.data ?? []).filter((quantity) => quantity.kind === "scalar" && !NOT_DRAWN.has(quantity.name)).map((quantity) => quantity.name);
  const curves = useExperimentCurves({ mission, experiment, quantity: tags },
    { enabled: tags.length > 0, refetchInterval: active ? LIVE_CURVES_MS : false });
  // Until its session has started there is nothing to read, which is not a failure.
  if (recorded.error?.code === "not_found") return <Text size="sm" c="dimmed">no metrics recorded yet</Text>;
  return (
    <Loading query={recorded}>
      {() => tags.length === 0 ? (
        <Text size="sm" c="dimmed">no metrics recorded yet</Text>
      ) : (
        <Loading query={curves}>
          {(shown) => (
            <SimpleGrid cols={{ base: 1, lg: 2 }}>
              {tags.map((tag, index) => {
                const drawn = shown[index];
                return drawn ? <MetricCurve key={tag} mission={mission} experiment={experiment} tag={tag} title={metricTitle(tag, tags)}
                  curves={drawn} active={active} /> : null;
              })}
            </SimpleGrid>
          )}
        </Loading>
      )}
    </Loading>
  );
}
