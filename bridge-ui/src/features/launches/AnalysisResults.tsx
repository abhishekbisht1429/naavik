/** A training mission's analyses on its checkpoint grid: the missions
 * analysing it (`/missions?analysing=`), their sessions compared
 * (`/comparisons/summary`, as the Comparisons page asks it), and what to
 * show of them -- one analysis (session file), its own settings when it
 * varies any, one metric's field, and which way is best. A mission that ran
 * elsewhere and is not fetched here is offered to fetch. */

import { ActionIcon, Group, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { IconArrowsLeftRight } from "@tabler/icons-react";
import { type ReactNode, useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { defaultField } from "../comparisons/acrossCheckpoints";
import { NotFetched } from "../comparisons/FetchMetrics";
import { comparisonQuery, missionsToFetch } from "../comparisons/search";
import { fieldHeader, type Summary } from "../comparisons/tables";
import { analysisFiles, type PlacedResults, placeResults, type ResultCell, resultCells, settingChoices } from "./analysisResults";

/** At most this many analysis missions are read. */
const ANALYSES_READ = 200;
/** While analyses are still queued or running, how often they and the
 * results are looked up again (ms). */
const PENDING_REFRESH = 60_000;

/** Which way a metric's best lies, as picked (none: no best marked). */
type Best = "max" | "min" | "none";

interface Choice {
  file: string | null;
  settings: string | null;
  tag: string | null;
  field: string | null;
  best: Best;
}

/** The selected analysis, with a metric when one is available. */
interface Shown {
  file: string;
  settings: string;
  tag: string | null;
  field: string;
  best: Best;
}

export interface ShownResults {
  cells: Map<string, ResultCell>;
  /** Iterations analysed, for the grid's rows. */
  iterations: number[];
}

function Controls({ summary, placed, choice, onChoice }: {
  summary: Summary;
  placed: PlacedResults;
  choice: Shown;
  onChoice: (choice: Choice) => void;
}) {
  const settings = settingChoices(placed.results, choice.file);
  const set = (change: Partial<Choice>) => onChoice({ ...choice, ...change });
  return (
    <Group align="end" gap="sm" aria-label="Analysis results shown">
      <Select size="xs" label="Analysis" data={analysisFiles(placed.results)} value={choice.file}
              onChange={(file) => file && set({ file, settings: null })} w={280} allowDeselect={false} />
      {settings.length > 1 && (
        <Select size="xs" label="Its settings" data={settings} value={choice.settings}
                onChange={(value) => value !== null && set({ settings: value })} w={240} allowDeselect={false} />
      )}
      {choice.tag !== null && (
        <>
          <Select size="xs" label="Metric" data={summary.metrics.map((metric) => metric.tag)} value={choice.tag}
                  onChange={(tag) => tag && set({ tag })} w={200} allowDeselect={false} searchable />
          <SegmentedControl size="xs" aria-label="Value shown" value={choice.field} onChange={(field) => set({ field })}
                            data={summary.fields.map((field) => ({ value: field, label: fieldHeader("", field, summary.last_n).trim() }))} />
          <SegmentedControl size="xs" aria-label="Best is" value={choice.best} onChange={(best) => set({ best: best as Best })}
                            data={[{ value: "max", label: "highest best" }, { value: "min", label: "lowest best" }, { value: "none", label: "no best" }]} />
        </>
      )}
    </Group>
  );
}

/** The choice with what is not picked (or no longer offered) filled in. */
function completed(choice: Choice, summary: Summary, placed: PlacedResults): Shown | null {
  const files = analysisFiles(placed.results);
  const file = choice.file !== null && files.includes(choice.file) ? choice.file : files[0];
  if (file === undefined) return null;
  const tags = summary.metrics.map((metric) => metric.tag);
  const tag = choice.tag !== null && tags.includes(choice.tag) ? choice.tag : tags[0] ?? null;
  const settings = settingChoices(placed.results, file);
  return {
    file,
    settings: choice.settings !== null && settings.includes(choice.settings) ? choice.settings : settings[0]!,
    tag,
    field: choice.field !== null && summary.fields.includes(choice.field) ? choice.field : defaultField(summary),
    best: choice.best,
  };
}

/** The launches analysing `mission` (newest first), those not ended yet,
 * and their sessions compared and placed at the checkpoints they analysed. */
export function useLaunchAnalyses(mission: string) {
  const analyses = useDomain("/api/v1/missions", { params: { query: { analysing: mission, limit: ANALYSES_READ } } });
  const newestFirst = useMemo(() => (analyses.data?.items ?? []).map((item) => item.mission), [analyses.data]);
  // Analyses still queued or running (one run after this mission waits for it to end): their
  // state is looked up on their hosts, so apart, and the grid does not wait for it.
  const running = useDomain(
    "/api/v1/missions",
    { params: { query: { analysing: mission, active: true, limit: ANALYSES_READ } } },
    { enabled: newestFirst.length > 0, refetchInterval: (query) => ((query.state.data?.items.length ?? 0) > 0 ? PENDING_REFRESH : false) },
  );
  const pending = running.data?.items ?? [];
  const summary = useDomain(
    "/api/v1/comparisons/summary",
    { params: { query: comparisonQuery({ mission: newestFirst, run: [], metric: [], seed_groups: false }) } },
    { enabled: newestFirst.length > 0, refetchInterval: pending.length > 0 ? PENDING_REFRESH : false },
  );
  const placed = useMemo(() => {
    if (!summary.data) return null;
    const oneSessionFile = new Map((analyses.data?.items ?? []).map((item) => [item.mission, item.one_session_file ?? null]));
    return placeResults(summary.data, mission, (analysis) => oneSessionFile.get(analysis) ?? null);
  }, [summary.data, analyses.data, mission]);
  return { analyses, newestFirst, running, pending, summary, placed };
}

/** The analyses of `mission` with their controls, then `children` given
 * what the grid shows of them (null: nothing). */
export function AnalysisResults({ mission, children }: { mission: string; children: (shown: ShownResults | null) => ReactNode }) {
  const { analyses, newestFirst, running, pending, summary, placed } = useLaunchAnalyses(mission);
  const [choice, setChoice] = useState<Choice>({ file: null, settings: null, tag: null, field: null, best: "none" });
  const shown = summary.data && placed ? completed(choice, summary.data, placed) : null;
  const { file, settings, tag, field, best } = shown ?? {};
  const results = useMemo((): ShownResults | null => {
    if (!placed || file === undefined || settings === undefined || tag === undefined || field === undefined) return null;
    const direction = best === "max" || best === "min" ? best : null;
    return {
      cells: resultCells(placed.results, { file, settings, tag, field, direction }, newestFirst),
      iterations: [...new Set(placed.results.map((result) => result.iteration))],
    };
  }, [placed, newestFirst, file, settings, tag, field, best]);

  const before = (
    <Text size="xs" c="dimmed">
      Analysis missions whose receipts were written before receipts named what they analyse are not found here; compare them on the
      Comparisons page.
    </Text>
  );
  const toFetch = missionsToFetch(summary.error, newestFirst);
  let panel: ReactNode;
  if (analyses.isPending) panel = <Text size="xs" c="dimmed">Loading…</Text>;
  else if (analyses.error) panel = <Text size="xs" c="red">its analyses could not be listed: {analyses.error.message}</Text>;
  else if (newestFirst.length === 0) panel = <Stack gap={2}><Text size="sm">No analyses of these checkpoints yet.</Text>{before}</Stack>;
  else if (toFetch.length > 0) panel = <NotFetched missions={toFetch} />;
  else if (summary.error) panel = <Text size="xs" c="red">its analyses could not be compared: {summary.error.message}</Text>;
  else if (!summary.data || !placed) panel = <Text size="xs" c="dimmed">Loading…</Text>;
  else {
    panel = (
      <Stack gap={4}>
        <Text size="sm">
          {newestFirst.length} analysis mission{newestFirst.length === 1 ? "" : "s"}, {placed.results.length} result
          {placed.results.length === 1 ? "" : "s"} placed on the grid
        </Text>
        {shown && <Controls summary={summary.data} placed={placed} choice={shown} onChoice={setChoice} />}
        {summary.data.metrics.length === 0 && (
          <Text size="xs" c="dimmed">No analysis metrics recorded</Text>
        )}
        {placed.notes.length > 0 && (
          <Text size="xs" c="dimmed" aria-label="Results not placed">{placed.notes.join("; ")}</Text>
        )}
        {before}
      </Stack>
    );
  }
  return (
    <Stack gap="xs">
      {running.error && (
        <Text size="xs" c="dimmed">whether its analyses are still running could not be looked up: {running.error.message}</Text>
      )}
      {pending.length > 0 && (
        <Group gap={6} aria-label="Analyses not ended">
          <Text size="xs">Waiting or running, placed when they end:</Text>
          {pending.map((item) => (
            <AnchorLink key={item.mission} to="/launches/$launch" params={{ launch: item.mission }} size="xs" ff="monospace">
              {item.mission}
            </AnchorLink>
          ))}
        </Group>
      )}
      {panel}
      {children(results)}
    </Stack>
  );
}

/** A checkpoint's result in its grid cell, linking to the analysis experiment. */
/** A result: its value, linking to its analysis experiment, and a toggle
 * marking it for comparing its recorded data (`mark`: as A, as B or not). */
export function ResultValue({ cell, mark, onMark }: { cell: ResultCell; mark?: "A" | "B" | null; onMark?: () => void }) {
  const { result } = cell;
  return (
    <Group gap={4} wrap="nowrap">
      {onMark && (
        <ActionIcon size="xs" variant={mark ? "filled" : "subtle"} aria-pressed={!!mark} onClick={onMark}
          aria-label={`Compare the recorded data of ${result.mission} · ${result.experiment}`}
          title={mark ? `Marked as ${mark}: click to unmark` : "Mark to compare its recorded data"}>
          {mark ? <Text size="xs" fw={700} c="inherit">{mark}</Text> : <IconArrowsLeftRight size={12} />}
        </ActionIcon>
      )}
      <AnchorLink
        to="/launches/$launch/experiments/$"
        params={{ launch: result.mission, _splat: result.experiment }}
        size="xs"
        fw={cell.best ? 700 : undefined}
        title={`${result.mission} · ${result.experiment}${cell.count > 1 ? ` (${cell.count} results, the newest shown)` : ""}`}
      >
        {cell.value === undefined ? "Open analysis" : cell.value === null ? "no value" : valueText(cell.value)}
        {cell.best ? " ★" : ""}
      </AnchorLink>
      {cell.count > 1 && <Text size="xs" c="dimmed">({cell.count})</Text>}
    </Group>
  );
}
