/** Choosing a launch's checkpoint for a checkpoint field: a launch (training
 * launches first, newest first), then a checkpoint on its experiment tree,
 * as the launch's page draws it; that iteration, or its experiment's newest
 * when the run starts. What is chosen is written as a reference
 * (`references.ts`), resolved where the run starts. `ChooseCheckpoint` is
 * the button a checkpoint field has beside its value, wherever it is drawn. */

import { Button, Group, Modal, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { usePaged } from "../../api/hooks";
import { CheckpointsRead } from "../launches/Checkpoints";
import { checkpointKey, type Listed } from "../launches/checkpointSelection";
import { ExperimentTree } from "../launches/ExperimentTree";
import { runsOfListing } from "../launches/experimentTree";
import { launchName, missionNameOf } from "../launches/launchIds";
import { plural } from "../missions/describe";
import { type CheckpointReference, parseReference, referenceSaid, referenceText } from "./references";

/** Which checkpoint of each experiment picked is taken: the one picked, or its experiment's newest when the run
 * starts. */
type Which = "picked" | "latest";

/** The checkpoints `selected` (`iteration@experiment` keys) of `launch`, as references taking `which`: one per
 * experiment for its newest. */
export function referencesOf(launch: string, selected: Iterable<string>, which: Which): CheckpointReference[] {
  const references = new Map<string, CheckpointReference>();
  for (const key of selected) {
    const at = key.indexOf("@");
    const experiment = key.slice(at + 1);
    const iteration = which === "latest" ? null : Number(key.slice(0, at));
    references.set(`${iteration}@${experiment}`, { launch, experiment, iteration });
  }
  return [...references.values()];
}

/** The launches offered, as a select's groups: those of `campaign` first (when given), then the other training
 * launches, then analyses; each newest first, as listed. */
function launchGroups(items: { mission: string; campaign: string | null; source_missions: string[]; host?: { name: string } | null }[],
  campaign: string | null) {
  const option = (item: (typeof items)[number]) => ({
    value: item.mission,
    label: `${launchName(item.mission, item.source_missions.length > 0)} · ${missionNameOf(item.mission)}`
      + (item.host?.name ? ` (on ${item.host.name})` : ""),
  });
  const ours = campaign === null ? [] : items.filter((item) => item.campaign === campaign);
  const rest = items.filter((item) => !ours.includes(item));
  return [
    { group: `In ${campaign}`, items: ours.map(option) },
    { group: "Training launches", items: rest.filter((item) => item.source_missions.length === 0).map(option) },
    { group: "Analyses", items: rest.filter((item) => item.source_missions.length > 0).map(option) },
  ].filter((group) => group.items.length > 0);
}

/** The checkpoints of `listed` to pick from: its experiment tree; one checkpoint, or (`several`) any. */
function PickOnTree({ listed, launch, several, initial, onPick }: {
  listed: Listed; launch: string; several: boolean; initial: CheckpointReference | null;
  onPick: (references: CheckpointReference[]) => void;
}) {
  const runs = useMemo(() => runsOfListing(listed), [listed]);
  const newest = (experiment: string) => Math.max(-1, ...(listed.experiments.find((item) => item.experiment === experiment)
    ?.checkpoints.map((checkpoint) => checkpoint.iteration ?? -1) ?? []));
  const [selected, setSelected] = useState<Set<string>>(() => {
    if (!initial || initial.launch !== launch) return new Set();
    const iteration = initial.iteration ?? newest(initial.experiment);
    return iteration >= 0 ? new Set([checkpointKey(initial.experiment, iteration)]) : new Set();
  });
  const [which, setWhich] = useState<Which>(initial?.launch === launch && initial.iteration === null ? "latest" : "picked");
  // One checkpoint unless several are asked for: a new one picked takes the place of the one before.
  const select = (next: Set<string>) => {
    if (several) return setSelected(next);
    const added = [...next].filter((key) => !selected.has(key));
    setSelected(added.length ? new Set([added[added.length - 1]!]) : next);
  };
  const references = referencesOf(launch, selected, which);
  const pathOf = (reference: CheckpointReference) => listed.experiments.find((item) => item.experiment === reference.experiment)
    ?.checkpoints.find((checkpoint) => checkpoint.iteration === reference.iteration)?.path;
  if (listed.experiments.every((item) => item.checkpoints.length === 0))
    return <Text size="sm" c="dimmed">This launch has no complete checkpoint yet.</Text>;
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">
        {several ? "Pick the checkpoints to start from: one experiment each." : "Pick the checkpoint to start from."}
      </Text>
      <ExperimentTree runs={runs} selecting={{ selected, onSelected: select }} checkpointsLit />
      <Group gap="xs">
        <Text size="sm">Take</Text>
        <SegmentedControl size="xs" value={which} onChange={(value) => setWhich(value as Which)} aria-label="Which checkpoint is taken"
          data={[{ value: "picked", label: several ? "the ones picked" : "the one picked" },
            { value: "latest", label: "its experiment's newest when launched" }]} />
      </Group>
      {references.length > 0 && (
        <Stack gap={2} aria-label="Chosen checkpoints">
          {references.map((reference) => (
            <Text key={referenceText(reference)} size="xs" ff="monospace">
              {referenceText(reference)}
              {reference.iteration !== null && pathOf(reference) && <Text span size="xs" c="dimmed"> · now {pathOf(reference)}</Text>}
            </Text>
          ))}
        </Stack>
      )}
      <Group justify="flex-end">
        <Button size="xs" disabled={references.length === 0} onClick={() => onPick(references)}>
          {references.length > 1 ? `Use these ${plural(references.length, "checkpoint")}` : "Use this checkpoint"}
        </Button>
      </Group>
    </Stack>
  );
}

/** The dialog choosing a checkpoint (`several`: checkpoints) of a launch; `current`: the field's value now (a
 * reference opens at its launch and checkpoint); `campaign`: its launches offered first. */
export function CheckpointPicker({ current = "", several = false, campaign = null, title = "Choose a checkpoint", onPick, onClose }: {
  current?: string; several?: boolean; campaign?: string | null; title?: string;
  onPick: (references: CheckpointReference[]) => void; onClose: () => void;
}) {
  const initial = parseReference(current);
  const [launch, setLaunch] = useState<string | null>(initial?.launch ?? null);
  const launches = usePaged("/api/v1/missions", { params: { query: { limit: 200 } } });
  const groups = useMemo(() => {
    const listed = launchGroups(launches.items, campaign);
    // The launch the field names stays offered, listed or not.
    const known = listed.some((group) => group.items.some((item) => item.value === launch));
    return launch && !known ? [{ group: "Named by the field", items: [{ value: launch, label: launch }] }, ...listed] : listed;
  }, [launches.items, campaign, launch]);
  return (
    <Modal opened onClose={onClose} size="xl" title={title}>
      <Stack>
        <Select label="Launch" placeholder={launches.isLoading ? "listing the launches…" : "pick a launch"} searchable
          data={groups} value={launch} onChange={setLaunch} allowDeselect={false} nothingFoundMessage="no such launch"
          maxDropdownHeight={320}
          description="the launch whose checkpoint the run starts from" />
        {launches.hasNextPage && (
          <Button size="compact-xs" variant="subtle" w="fit-content" onClick={() => void launches.more()}>List older launches</Button>
        )}
        {launch && (
          <CheckpointsRead key={launch} mission={launch}>
            {(listed) => <PickOnTree listed={listed} launch={launch} several={several} initial={initial} onPick={onPick} />}
          </CheckpointsRead>
        )}
      </Stack>
    </Modal>
  );
}

/** A checkpoint field's way to choose its checkpoint (`several`: its checkpoints, for a vary row), beside its
 * value: `onPick` is given the references chosen, as the field writes them. */
export function ChooseCheckpoint({ address, current = "", several = false, campaign = null, onPick }: {
  address: string; current?: string; several?: boolean; campaign?: string | null; onPick: (texts: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="compact-xs" variant="light" tt="none" aria-label={`Choose a checkpoint for ${address}`} onClick={() => setOpen(true)}>
        Choose a checkpoint…
      </Button>
      {open && (
        <CheckpointPicker current={current} several={several} campaign={campaign}
          title={several ? `Choose checkpoints for ${address}` : `Choose a checkpoint for ${address}`}
          onClose={() => setOpen(false)}
          onPick={(references) => {
            onPick(references.map(referenceText));
            setOpen(false);
          }} />
      )}
    </>
  );
}

/** What a checkpoint field holding `text` takes, said under it (nothing for a path). */
export function ReferenceNote({ text }: { text: string }) {
  const said = referenceSaid(text);
  if (!said) return null;
  return <Text size="xs" c={said.wrong ? "red" : "dimmed"} aria-label="The checkpoint it names">{said.said}</Text>;
}
