/** A training launch's analyses and their results: the launches analysing
 * it (`/missions?analysing=`), their sessions compared (`/comparisons/summary`,
 * as the Comparisons page asks it) and placed at the checkpoints they
 * analysed (`useLaunchAnalyses`); and one analysis's results on its grid
 * (`ResultsOf`): its own settings when its launches vary any, one metric's
 * field, and which way is best. */

import { ActionIcon, Group, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { IconArrowsLeftRight } from "@tabler/icons-react";
import { type ReactNode, useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { defaultField } from "../comparisons/acrossCheckpoints";
import { comparisonQuery } from "../comparisons/search";
import { fieldHeader, type Summary } from "../comparisons/tables";
import { type AnalysisResult, placeResults, type ResultCell, resultCells, settingChoices } from "./analysisResults";

/** At most this many analysis missions are read. */
const ANALYSES_READ = 200;
/** While analyses are still queued or running, how often they and the
 * results are looked up again (ms). */
const PENDING_REFRESH = 60_000;

/** Which way a metric's best lies, as picked (none: no best marked). */
type Best = "max" | "min" | "none";

interface Choice {
  settings: string | null;
  tag: string | null;
  field: string | null;
  best: Best;
}

/** What is shown, with a metric when one is available. */
interface Shown {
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

function Controls({ summary, settings, choice, onChoice }: {
  summary: Summary;
  settings: string[];
  choice: Shown;
  onChoice: (choice: Choice) => void;
}) {
  const set = (change: Partial<Choice>) => onChoice({ ...choice, ...change });
  return (
    <Group align="end" gap="sm" aria-label="Analysis results shown">
      {settings.length > 1 && (
        <Select size="xs" label="Analysis settings" data={settings} value={choice.settings}
                description="Its launches ran it with different settings: the results of one combination are shown"
                onChange={(value) => value !== null && set({ settings: value })} w={320} allowDeselect={false} />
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
function completed(choice: Choice, summary: Summary, settings: string[]): Shown | null {
  if (settings.length === 0) return null;
  const tags = summary.metrics.map((metric) => metric.tag);
  return {
    settings: choice.settings !== null && settings.includes(choice.settings) ? choice.settings : settings[0]!,
    tag: choice.tag !== null && tags.includes(choice.tag) ? choice.tag : tags[0] ?? null,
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

/** One analysis's `results` (of one session file, in the launches shown)
 * with their controls, then `children` given what the grid shows of them
 * (null: nothing). A checkpoint analysed in several launches shows the
 * newest's (`newestFirst`). */
export function ResultsOf({ summary, results, file, newestFirst, children }: {
  summary: Summary;
  results: AnalysisResult[];
  file: string;
  newestFirst: string[];
  children: (shown: ShownResults | null) => ReactNode;
}) {
  const settings = useMemo(() => settingChoices(results, file), [results, file]);
  const [choice, setChoice] = useState<Choice>({ settings: null, tag: null, field: null, best: "none" });
  const shown = completed(choice, summary, settings);
  const { settings: combination, tag, field, best } = shown ?? {};
  const cells = useMemo((): ShownResults | null => {
    if (combination === undefined || tag === undefined || field === undefined) return null;
    const direction = best === "max" || best === "min" ? best : null;
    return {
      cells: resultCells(results, { file, settings: combination, tag, field, direction }, newestFirst),
      iterations: [...new Set(results.map((result) => result.iteration))],
    };
  }, [results, file, newestFirst, combination, tag, field, best]);
  return (
    <Stack gap="xs">
      {shown && <Controls summary={summary} settings={settings} choice={shown} onChoice={setChoice} />}
      {summary.metrics.length === 0 && <Text size="xs" c="dimmed">No analysis metrics recorded</Text>}
      {children(cells)}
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
