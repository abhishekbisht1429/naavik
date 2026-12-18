/** An experiment's recorded scalars drawn over iterations: one figure per
 * quantity (its own y axis, so a loss and a learning rate do not flatten
 * each other), read on the experiment's host and kept up to date while it
 * runs. Zoomed into a long curve, the range looked at is asked for in full
 * detail. Each figure zooms alone. The figures are in groups by their tag
 * (`dct/kl`: group `dct`), pinned ones first, apart. A picture the session
 * recorded is in the group its name says, after the charts of that group, with
 * an axis of its iterations to slide along. */

import { ActionIcon, Group, SimpleGrid, Stack, Text, Title, Tooltip, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight, IconPin, IconPinFilled } from "@tabler/icons-react";
import { useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import { type Curves, useCurvesShown, useExperimentCurves } from "../../api/presentation";
import { CurvesFigure, useFigurePreferences } from "../../ui/figures";
import { Loading } from "../../ui/Loading";
import { type Pins, usePins } from "../../ui/pins";
import { REFRESH_MS } from "../launches/LaunchesPage";
import { ValueAlongIterations } from "../sessionData/DataViews";
import { type DataSaved, recordedNames } from "../sessionData/views";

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

/** The optimizer's group: first. */
const OPTIMIZER = "optimizer";
/** Where the charts whose tag names no group are: last. */
export const OTHER_GROUP = "Other";

/** Where the chart of `tag` goes and what it is called there: the optimizer's in `optimizer`, by what they
 * are (`metricTitle`); any other in its tag's part before the last `/`, named by the rest (`dct/kl`: `dct`,
 * `kl`; `a/b/c`: `a/b`, `c`); one with no `/` in `Other`, by its tag. `title`: its name on its own. */
export function chartPlace(tag: string, tags: string[]): { group: string; name: string; title: string } {
  const title = metricTitle(tag, tags);
  if (tag.startsWith(`${OPTIMIZER}/`)) return { group: OPTIMIZER, name: title, title };
  const cut = tag.lastIndexOf("/");
  return cut > 0 ? { group: tag.slice(0, cut), name: tag.slice(cut + 1), title } : { group: OTHER_GROUP, name: tag, title };
}

/** The groups of `tags` in order: the optimizer's, the others by name, `Other` last; each its tags as recorded. */
export function chartGroups(tags: string[]): [string, string[]][] {
  const groups = new Map<string, string[]>();
  for (const tag of tags) {
    const { group } = chartPlace(tag, tags);
    groups.set(group, [...(groups.get(group) ?? []), tag]);
  }
  const rank = (group: string) => (group === OPTIMIZER ? 0 : group === OTHER_GROUP ? 2 : 1);
  return [...groups].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }));
}

function MetricCurve({ mission, experiment, tag, title, name, curves, active, pins }: {
  mission: string; experiment: string; tag: string;
  /** Its name on its own (the figure's); `name`: in its group's heading. */
  title: string; name: string; curves: Curves; active: boolean; pins: Pins;
}) {
  const [{ pointsPerLine, runningEveryMs }] = useFigurePreferences();
  const shown = useCurvesShown(curves);
  const detail = useExperimentCurves({ mission, experiment, quantity: [tag], max_points: pointsPerLine, ...shown.detail },
    { enabled: shown.detail !== null, refetchInterval: active ? runningEveryMs ?? false : false, gcTime: 0 });
  return (
    <Stack gap={4} data-metric-chart={title}>
      <Group gap={6} wrap="nowrap">
        <Title order={6} style={{ overflowWrap: "anywhere" }}>{name}</Title>
        <PinChart tag={tag} title={title} pins={pins} />
      </Group>
      <CurvesFigure curves={curves} detail={shown.detail !== null ? detail.data?.[0] ?? null : null} live={active}
        label={`${title} over iterations`} onShown={shown.onShown} />
    </Stack>
  );
}

function PinChart({ tag, title, pins, what = "chart" }: { tag: string; title: string; pins: Pins; what?: "chart" | "picture" }) {
  const pinned = pins.isPinned(tag);
  const label = `${pinned ? "Unpin" : "Pin"} ${what} ${title}`;
  return (
    <Tooltip label={pinned ? "Unpin: back in its group" : "Pin: shown first, on every run recording it"}>
      <ActionIcon size="xs" variant={pinned ? "light" : "subtle"} aria-label={label} aria-pressed={pinned}
        disabled={!pins.ready} onClick={() => pins.toggle(tag)}>
        {pinned ? <IconPinFilled size={14} /> : <IconPin size={14} />}
      </ActionIcon>
    </Tooltip>
  );
}

/** A group of charts: its name and how many, open until folded. */
function ChartGroup({ name, count, children }: { name: string; count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <Stack gap="xs" role="region" aria-label={`Charts: ${name}`}>
      <UnstyledButton onClick={() => setOpen(!open)} aria-expanded={open} style={{ alignSelf: "flex-start" }}>
        <Group gap={6} wrap="nowrap">
          {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
          <Text fw={600} ff="monospace" size="sm">{name}</Text>
          <Text size="xs" c="dimmed">{count}</Text>
        </Group>
      </UnstyledButton>
      {open && <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg" verticalSpacing="lg">{children}</SimpleGrid>}
    </Stack>
  );
}

/** A picture the session drew, at the iteration slid to. */
function RecordedPicture({ mission, experiment, name, files, saved, active, heading, pins }: {
  mission: string; experiment: string; name: string; files: DataSaved[]; saved: DataSaved[]; active: boolean; heading: string; pins: Pins;
}) {
  return (
    <Stack gap={4} data-recorded-picture={name}>
      <Group gap={6} wrap="nowrap">
        <Title order={6} style={{ overflowWrap: "anywhere" }}>{heading}</Title>
        <PinChart tag={picturePin(name)} title={name} pins={pins} what="picture" />
      </Group>
      <ValueAlongIterations mission={mission} experiment={experiment} name={name} files={files} saved={saved} live={active} />
    </Stack>
  );
}

/** A picture's pin: apart from a scalar's of the same name. */
const picturePin = (name: string) => `picture:${name}`;

/** One of what is drawn: a scalar's chart or a picture, by its name. */
interface Drawn {
  name: string;
  pin: string;
  /** `heading`: what it is called where it is. */
  draw: (heading: string) => React.ReactNode;
}

/** `saved`: the data files the session wrote so far. Its pictures are drawn among the charts. */
export default function MetricCharts({ mission, experiment, saved, active }: {
  mission: string; experiment: string; saved: DataSaved[]; active: boolean;
}) {
  const recorded = useDomain("/api/v1/presentation/experiment/quantities", { params: { query: { mission, experiment } } },
    { refetchInterval: active ? REFRESH_MS : false });
  const tags = (recorded.data ?? []).filter((quantity) => quantity.kind === "scalar" && !NOT_DRAWN.has(quantity.name)).map((quantity) => quantity.name);
  const pictures = useMemo(() => recordedNames(saved.filter((file) => file.kind === "picture")), [saved]);
  const [{ pointsPerLine, runningEveryMs }] = useFigurePreferences();
  const pins = usePins("charts");
  const curves = useExperimentCurves({ mission, experiment, quantity: tags, max_points: pointsPerLine },
    { enabled: tags.length > 0, refetchInterval: active ? runningEveryMs ?? false : false });

  const items: Drawn[] = [
    ...tags.flatMap((tag, at) => {
      const drawn = curves.data?.[at];
      return drawn ? [{ name: tag, pin: tag, draw: (heading: string) => (
        <MetricCurve key={tag} mission={mission} experiment={experiment} tag={tag} title={chartPlace(tag, tags).title}
          name={heading} curves={drawn} active={active} pins={pins} />
      ) }] : [];
    }),
    ...pictures.map(({ name, files }) => ({ name, pin: picturePin(name), draw: (heading: string) => (
      <RecordedPicture key={picturePin(name)} mission={mission} experiment={experiment} name={name} files={files} saved={saved} active={active}
        heading={heading} pins={pins} />
    ) })),
  ];
  const pinned = items.filter((item) => pins.isPinned(item.pin));
  const others = items.filter((item) => !pins.isPinned(item.pin));
  // Until its session has started there is nothing to read, which is not a failure.
  const unread = recorded.error?.code === "not_found";
  const nothing = <Text size="sm" c="dimmed">no metrics recorded yet</Text>;
  return (
    <Stack gap="lg">
      {unread ? pictures.length === 0 && nothing
        : <Loading query={recorded}>{() => tags.length === 0 && pictures.length === 0 && nothing}</Loading>}
      {tags.length > 0 && <Loading query={curves}>{() => null}</Loading>}
      {pinned.length > 0 && (
        <ChartGroup name="Pinned" count={pinned.length}>{pinned.map((item) => item.draw(chartPlace(item.name, tags).title))}</ChartGroup>
      )}
      {chartGroups([...new Set(others.map((item) => item.name))]).map(([group]) => {
        const members = others.filter((item) => chartPlace(item.name, tags).group === group);
        return <ChartGroup key={group} name={group} count={members.length}>{members.map((item) => item.draw(chartPlace(item.name, tags).name))}</ChartGroup>;
      })}
    </Stack>
  );
}
