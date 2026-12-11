/** An analysis's results over a training launch's checkpoints
 * (`/launches/$launch/analysis/results?file=&launches=`): "what did this
 * analysis find as the model trained?". One analysis launch's own page
 * (`launches` one), or every launch that analysed with that session file
 * together (none; several: those), each linked to its own; the runs shown
 * (by the settings they differ in), page-wide choices (the value of each
 * analysis, each run or seeds averaged, what colours the lines), and one
 * quantity at a time: a single value through training and its numbers; a quantity with an axis per run and at one point.
 * Every number is the core's (`naavik.presentation`); the page arranges. */

import { Code, Group, MultiSelect, Select, SegmentedControl, Stack, Text, Title } from "@mantine/core";
import { useMemo, useState } from "react";

import { type AnalysisQuantities, type AnalysisSetting, useAnalysis } from "../../api/analysis";
import { useDomain } from "../../api/hooks";
import { ago, settingText } from "../../ui/format";
import { AnchorLink, BackLink, ButtonLink } from "../../ui/links";
import { NotFetched } from "../comparisons/FetchMetrics";
import { missionsToFetch } from "../comparisons/search";
import { plural } from "../missions/describe";
import { runSettings, settingLabels, type Where } from "./resultsTable";
import { type Asking, AxisSections, SingleValueSections } from "./ResultsSections";

/** At most this many analysis launches are read. */
const ANALYSES_READ = 200;
/** While analyses are still queued or running, how often they are looked up again (ms). */
const PENDING_REFRESH = 60_000;

type Launch = { mission: string; created?: string | null; description?: string | null };

/** The analyses shown: one (its own page, with the way to see it with the file's others), or several
 * together, each linked to its own page. */
function ShownAnalyses({ training, file, launches, items, own, shown }: {
  training: string; file: string; launches: string[]; items: Map<string, Launch>; own: string | null; shown: string[];
}) {
  if (own !== null) {
    const item = items.get(own);
    const others = launches.filter((launch) => launch !== own).length;
    return (
      <Group gap="xs" aria-label="Analyses shown">
        <Text size="sm">
          {item?.created ? `Launched ${ago(item.created)}` : "This analysis"}{item?.description ? ` · ${item.description}` : ""}
        </Text>
        {others > 0 && (
          <ButtonLink to="/launches/$launch/analysis/results" params={{ launch: training }} search={{ file }} size="compact-xs" variant="light">
            {`Show together with the ${plural(others, "other analysis", "other analyses")} with this file`}
          </ButtonLink>
        )}
      </Group>
    );
  }
  return (
    <Stack gap={2} aria-label="Analyses shown">
      <Group gap={6}>
        <Text size="sm">{`${shown.length} analyses with this file, together:`}</Text>
        {shown.map((launch) => (
          <AnchorLink key={launch} to="/launches/$launch/analysis/results" params={{ launch: training }} search={{ file, launches: [launch] }}
            size="sm" ff="monospace" title={items.get(launch)?.created ? `launched ${ago(items.get(launch)!.created!)}` : undefined}>
            {launch}
          </AnchorLink>
        ))}
      </Group>
      <Text size="xs" c="dimmed">A checkpoint analysed by several shows the newest's result. Each opens on its own page.</Text>
    </Stack>
  );
}

/** Each setting with more than one value: which values are shown (none picked: all). */
function ShowRunsWhere({ settings, labels, where, onWhere, shown, total }: {
  settings: AnalysisSetting[]; labels: Map<string, string>; where: Where; onWhere: (next: Where) => void; shown: number; total: number;
}) {
  if (settings.length === 0) return null;
  return (
    <Group gap="sm" align="end" role="group" aria-label="Show runs where">
      <Text size="sm" pb={4}>Show runs where</Text>
      {settings.map((setting) => {
        const label = labels.get(setting.name) ?? setting.name;
        return (
          <MultiSelect key={setting.name} size="xs" label={label} aria-label={label} title={setting.name} placeholder={where[setting.name]?.length ? undefined : "all"}
            data={setting.values.map((value) => settingText(value))} value={where[setting.name] ?? []} w={180} clearable
            onChange={(values) => {
              const next = { ...where };
              if (values.length) next[setting.name] = values;
              else delete next[setting.name];
              onWhere(next);
            }} />
        );
      })}
      <Text size="xs" c="dimmed" pb={6}>{shown} of {plural(total, "run")} shown</Text>
    </Group>
  );
}

/** The value of `setting` shown: the one picked while it is one of its values, else its first. */
function pickedOf(setting: AnalysisSetting, picked: Record<string, string>): string {
  const values = setting.values.map((value) => settingText(value));
  const chosen = picked[setting.name];
  return chosen !== undefined && values.includes(chosen) ? chosen : values[0]!;
}

/** The analysis's own settings that differ between its runs: one value of each is shown. */
function AnalysisSettings({ settings, labels, picked, onPicked, together }: {
  settings: AnalysisSetting[]; labels: Map<string, string>; picked: Record<string, string>; onPicked: (next: Record<string, string>) => void;
  together: boolean;
}) {
  if (settings.length === 0) return null;
  return (
    <Group gap="sm" align="end" role="group" aria-label="Analysis settings">
      <Text size="sm" pb={4}>{together ? "These analyses ran with several values of" : "This analysis ran with several values of"}</Text>
      {settings.map((setting) => {
        const label = labels.get(setting.name) ?? setting.name;
        const values = setting.values.map((value) => settingText(value));
        return (
          <Select key={setting.name} size="xs" label={label} aria-label={`Analysis setting ${label}`} title={setting.name} data={values} w={160}
            value={pickedOf(setting, picked)} allowDeselect={false}
            onChange={(value) => value !== null && onPicked({ ...picked, [setting.name]: value })} />
        );
      })}
    </Group>
  );
}

/** The page's choices about one quantity and every view of it. */
function Results({ measured, base, running, together }: {
  measured: AnalysisQuantities; base: { mission: string[]; analysis?: string }; running: boolean; together: boolean;
}) {
  const quantities = measured.quantities;
  const settings = measured.settings as AnalysisSetting[];
  const labels = useMemo(() => settingLabels(settings), [settings]);
  const varied = useMemo(() => runSettings(settings).filter((setting) => setting.values.length > 1), [settings]);
  const own = useMemo(() => settings.filter((setting) => setting.of === "analysis" && setting.values.length > 1), [settings]);
  const seeds = varied.some((setting) => setting.seed);
  const colours = varied.filter((setting) => !setting.seed);
  const [shownWhere, setShownWhere] = useState<Where>({});
  const [ownPicked, setOwnPicked] = useState<Record<string, string>>({});
  const [averaged, setAveraged] = useState(false);
  const [colourPicked, setColourPicked] = useState<string | null>(null);
  const [quantityPicked, setQuantityPicked] = useState<string | null>(null);
  const [fieldPicked, setFieldPicked] = useState<string | null>(null);
  // Opens on a quantity that is not only a weight of others.
  const quantity = quantities.find((each) => each.name === quantityPicked) ?? quantities.find((each) => each.weighs.length === 0) ?? quantities[0];
  const field = quantity && fieldPicked !== null && quantity.fields.includes(fieldPicked) ? fieldPicked : quantity?.fields[0];
  // Lines open coloured by the varied setting with the fewest values.
  const colourBy = colourPicked !== null && colours.some((setting) => setting.name === colourPicked) ? colourPicked
    : [...colours].sort((a, b) => a.values.length - b.values.length)[0]?.name ?? null;
  const where = useMemo(() => {
    const kept: Where = { ...shownWhere };
    for (const setting of own) kept[setting.name] = [pickedOf(setting, ownPicked)];
    return kept;
  }, [shownWhere, own, ownPicked]);
  const runs = measured.runs as Asking["runs"];
  const shown = runs.filter((run) => Object.entries(shownWhere).every(([name, allowed]) => !(name in run.settings) || allowed.includes(settingText(run.settings[name])))).length;
  const order = useMemo(() => runSettings(settings).map((setting) => setting.name), [settings]);
  if (!quantity || !field) return <Text size="sm">These analyses recorded nothing to show yet.</Text>;
  const asking: Asking = {
    base: { ...base, seed_groups: averaged }, quantity, field, runs, settings, where, order, colourBy, running,
  };
  const fieldLabel = (name: string) => (name === "mean" ? (quantity.role === "progress" ? "the last" : "mean over the data it went through")
    : name === "min" ? "lowest" : name === "max" ? "highest" : name);
  return (
    <Stack gap="lg">
      <Stack gap="xs" p="sm" style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8 }}>
        <AnalysisSettings settings={own} labels={labels} picked={ownPicked} onPicked={setOwnPicked} together={together} />
        <ShowRunsWhere settings={varied} labels={labels} where={shownWhere} onWhere={setShownWhere} shown={shown} total={runs.length} />
        <Group gap="lg" align="end">
          <Select size="xs" label="Quantity" aria-label="Quantity" searchable w={260} allowDeselect={false}
            data={quantities.map((each) => ({ value: each.name, label: each.axis ? `${each.name} · per ${each.axis}` : each.name }))}
            value={quantity.name} onChange={(value) => value !== null && setQuantityPicked(value)} />
          {quantity.fields.length > 1 && (
            <Stack gap={2}>
              <Text size="xs" fw={500}>Value of each analysis</Text>
              <SegmentedControl size="xs" aria-label="Value of each analysis" value={field} onChange={setFieldPicked}
                data={quantity.fields.map((each) => ({ value: each, label: fieldLabel(each) }))} />
            </Stack>
          )}
          {seeds && (
            <Stack gap={2}>
              <Text size="xs" fw={500}>Training runs</Text>
              <SegmentedControl size="xs" aria-label="Training runs" value={averaged ? "averaged" : "each"} onChange={(value) => setAveraged(value === "averaged")}
                data={[{ value: "each", label: "each run" }, { value: "averaged", label: "runs that differ only in seed, averaged" }]} />
            </Stack>
          )}
          {colours.length > 1 && (
            <Select size="xs" label="Colour lines by" aria-label="Colour lines by" w={180} allowDeselect={false}
              data={colours.map((setting) => ({ value: setting.name, label: labels.get(setting.name) ?? setting.name }))}
              value={colourBy} onChange={setColourPicked} />
          )}
        </Group>
        {quantity.weight && <Text size="xs" c="dimmed">each value of {quantity.name} is weighed by {quantity.weight}</Text>}
      </Stack>
      <Title order={4} tt="uppercase" fz="sm">{quantity.name}{quantity.axis ? ` · per ${quantity.axis}` : ""}</Title>
      {/* Keyed: another quantity starts with its own choices and zoom. */}
      {quantity.axis ? <AxisSections key={quantity.name} asking={asking} /> : <SingleValueSections key={quantity.name} asking={asking} />}
      {measured.notes.length > 0 && (
        <Stack gap={2} aria-label="Notes">
          {measured.notes.map((note) => <Text key={note} size="xs" c="dimmed">{note}</Text>)}
        </Stack>
      )}
    </Stack>
  );
}

export function AnalysisResultsPage({ launch, file, launches: asked = [] }: {
  launch: string;
  file: string;
  /** The analysis launches shown: one, its own page; none, every one that analysed with `file`. */
  launches?: string[];
}) {
  const analyses = useDomain("/api/v1/missions", { params: { query: { analysing: launch, limit: ANALYSES_READ } } });
  const newestFirst = useMemo(() => (analyses.data?.items ?? []).map((item) => item.mission), [analyses.data]);
  // Analyses still queued or running: looked up on their hosts, apart, so the results do not wait for it.
  const running = useDomain(
    "/api/v1/missions",
    { params: { query: { analysing: launch, active: true, limit: ANALYSES_READ } } },
    { enabled: newestFirst.length > 0, refetchInterval: (query) => ((query.state.data?.items.length ?? 0) > 0 ? PENDING_REFRESH : false) },
  );
  const pending = running.data?.items ?? [];
  const analysis = file || undefined;
  // What every launch of the file measured: the launches to choose from, the runs and their settings.
  const measured = useAnalysis("/api/v1/presentation/analysis/quantities",
    { params: { query: { mission: newestFirst, seed_groups: false, analysis } } }, { enabled: newestFirst.length > 0, running: pending.length > 0 });
  const withFile = useMemo(() => newestFirst.filter((mission) => measured.data?.launches.includes(mission)), [newestFirst, measured.data]);
  const chosen = asked.filter((mission) => withFile.includes(mission));
  // The chosen launches' own runs and settings (of every launch: values none of them has, matching nothing).
  const chosenMeasured = useAnalysis("/api/v1/presentation/analysis/quantities",
    { params: { query: { mission: chosen, seed_groups: false, analysis } } }, { enabled: chosen.length > 0, running: pending.length > 0 });
  const shownMeasured = chosen.length > 0 ? chosenMeasured : measured;
  const shown = chosen.length ? chosen : withFile;
  // One analysis's own page (also when it is the file's only one).
  const own = shown.length === 1 ? shown[0]! : null;
  const items = useMemo(() => new Map<string, Launch>((analyses.data?.items ?? []).map((item) => [item.mission, item])), [analyses.data]);
  const toFetch = missionsToFetch(measured.error, newestFirst);
  let body;
  if (analyses.isPending) body = <Text size="sm" c="dimmed">Finding its analyses…</Text>;
  else if (analyses.error) body = <Text size="sm" c="red">its analyses could not be listed: {analyses.error.message}</Text>;
  else if (newestFirst.length === 0) body = <Text size="sm">No results of this analysis for this launch yet.</Text>;
  else if (toFetch.length > 0) body = <NotFetched missions={toFetch} />;
  else if (measured.error && !measured.waiting) {
    body = /analysed|ran/.test(measured.error.message)
      ? <Text size="sm">No results of this analysis for this launch yet. <Text span size="xs" c="dimmed">({measured.error.message})</Text></Text>
      : <Text size="sm" c="red">its analyses could not be read: {measured.error.message}</Text>;
  } else if (chosen.length > 0 && chosenMeasured.error && !chosenMeasured.waiting) {
    body = <Text size="sm" c="red">the launches chosen could not be read: {chosenMeasured.error.message}</Text>;
  } else if (!shownMeasured.data) {
    body = <Text size="sm" c="dimmed">{measured.slow ? `Reading the analyses of ${plural(newestFirst.length, "launch", "launches")} (the first time after the bridge starts, every analysis is read once)…` : "Reading its analyses…"}</Text>;
  } else {
    body = (
      <Stack gap="md">
        <ShownAnalyses training={launch} file={file} launches={withFile} items={items} own={own} shown={shown} />
        <Results key={chosen.join(" ")} measured={shownMeasured.data} base={{ mission: shown, analysis }} running={pending.length > 0}
          together={own === null} />
        <Group>
          <ButtonLink to="/comparisons" search={{ mission: shown, run: [], metric: [], seed_groups: true }} variant="light" size="xs">
            {own === null ? "Open these launches in Comparisons" : "Open this launch in Comparisons"}
          </ButtonLink>
        </Group>
      </Stack>
    );
  }
  return (
    <Stack>
      <BackLink to="/launches/$launch/analysis" params={{ launch }}>Back to analysing {launch}</BackLink>
      <Title order={3} style={{ overflowWrap: "anywhere" }}>
        Analysis results · <Code fz="inherit">{chosen.length === 1 ? chosen[0] : file}</Code>
      </Title>
      <Text size="sm" c="dimmed">
        {chosen.length === 1 && <>with <Code fz="inherit">{file}</Code>{" "}</>}
        of the training{" "}
        <AnchorLink to="/launches/$launch" params={{ launch }} size="sm" ff="monospace">{launch}</AnchorLink>
        {shownMeasured.data ? ` · ${plural(shownMeasured.data.runs.length, "run")} analysed` : ""}
      </Text>
      {pending.length > 0 && (
        <Group gap={6} aria-label="Analyses not ended">
          <Text size="xs">Waiting or running, shown as they end:</Text>
          {pending.map((item) => (
            <AnchorLink key={item.mission} to="/launches/$launch" params={{ launch: item.mission }} size="xs" ff="monospace">
              {item.mission}
            </AnchorLink>
          ))}
        </Group>
      )}
      {body}
    </Stack>
  );
}
