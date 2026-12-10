/** An experiment's recorded scalars drawn over iterations: one figure per
 * quantity (its own y axis, so a loss and a learning rate do not flatten
 * each other), read on the experiment's host and kept up to date while it
 * runs. Zoomed into a long curve, the range looked at is asked for in full
 * detail. The figures move together: one range for the page. */

import { SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useDomain } from "../../api/hooks";
import { type Curves, useCurvesShown, useExperimentCurves } from "../../api/presentation";
import { CurvesFigure, SharedRange, useFigurePreferences } from "../../ui/figures";
import { Loading } from "../../ui/Loading";
import { REFRESH_MS } from "../launches/LaunchesPage";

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
  const [{ pointsPerLine, runningEveryMs }] = useFigurePreferences();
  const shown = useCurvesShown(curves);
  const detail = useExperimentCurves({ mission, experiment, quantity: [tag], max_points: pointsPerLine, ...shown.detail },
    { enabled: shown.detail !== null, refetchInterval: active ? runningEveryMs ?? false : false, gcTime: 0 });
  return (
    <Stack gap={4} data-metric-chart={title}>
      <Title order={6}>{title}</Title>
      <CurvesFigure curves={curves} detail={shown.detail !== null ? detail.data?.[0] ?? null : null} live={active}
        label={`${title} over iterations`} onShown={shown.onShown} />
    </Stack>
  );
}

export default function MetricCharts({ mission, experiment, active }: { mission: string; experiment: string; active: boolean }) {
  const recorded = useDomain("/api/v1/presentation/experiment/quantities", { params: { query: { mission, experiment } } },
    { refetchInterval: active ? REFRESH_MS : false });
  const tags = (recorded.data ?? []).filter((quantity) => quantity.kind === "scalar" && !NOT_DRAWN.has(quantity.name)).map((quantity) => quantity.name);
  const [{ pointsPerLine, runningEveryMs }] = useFigurePreferences();
  const curves = useExperimentCurves({ mission, experiment, quantity: tags, max_points: pointsPerLine },
    { enabled: tags.length > 0, refetchInterval: active ? runningEveryMs ?? false : false });
  // Until its session has started there is nothing to read, which is not a failure.
  if (recorded.error?.code === "not_found") return <Text size="sm" c="dimmed">no metrics recorded yet</Text>;
  return (
    <Loading query={recorded}>
      {() => tags.length === 0 ? (
        <Text size="sm" c="dimmed">no metrics recorded yet</Text>
      ) : (
        <Loading query={curves}>
          {(shown) => (
            <SharedRange>
              <SimpleGrid cols={{ base: 1, lg: 2 }}>
                {tags.map((tag, index) => {
                  const drawn = shown[index];
                  return drawn ? <MetricCurve key={tag} mission={mission} experiment={experiment} tag={tag} title={metricTitle(tag, tags)}
                    curves={drawn} active={active} /> : null;
                })}
              </SimpleGrid>
            </SharedRange>
          )}
        </Loading>
      )}
    </Loading>
  );
}
