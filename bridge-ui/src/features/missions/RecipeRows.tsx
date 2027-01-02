/** A recipe's overrides and vary rows, as forms: each row an address picked
 * from the session's places and its value (a vary row's values) typed, a
 * checkpoint place's chosen. The mission builder's (a recipe of a job of its
 * draft), and the rows of a session launched by itself (the one recipe of
 * its generated mission). */

import { ActionIcon, Button, Group, Select, Stack, Text, TextInput } from "@mantine/core";
import { useEffect, useMemo, useState } from "react";

import type { Model } from "../../api/models";
import { ChooseCheckpoint, ReferenceNote } from "../checkpoints/CheckpointPicker";
import { isCheckpointField } from "../checkpoints/references";
import type { Schema } from "../configs/session";
import {
  addressKey, addressLabel, addressOfRow, launchOnly, type Mission, type MissionAddress, type Problem, problemsAt, type RowField, rowPlace,
  valueOf, valuesOf, valuesText, valueText, withRowAdded, withRowAddress, withRowRemoved, withRowValue,
} from "./draft";

export type Change = (change: (mission: Mission) => Mission) => void;

export function Problems({ problems }: { problems: Problem[] }) {
  return problems.map((problem) => (
    <Text key={`${problem.kind}:${problem.message}`} size="xs" c={launchOnly(problem) ? "yellow.8" : "red"}>
      {problem.message}
    </Text>
  ));
}

/** An address picked from the session's places (the row's own kept as an
 * option when the session has no such place: the preview says why). */
function AddressPicker({ places, address, label, deprecations, onPick }: {
  places: MissionAddress[];
  address: MissionAddress | null;
  label: string;
  deprecations: PlaceKinds["deprecations"];
  onPick: (address: MissionAddress) => void;
}) {
  const options = useMemo(() => {
    const listed = places.map((place) => ({ value: addressKey(place),
      label: `${addressLabel(place)}${deprecations.has(addressKey(place)) ? " (deprecated)" : ""}` }));
    if (address && !listed.some((option) => option.value === addressKey(address))) {
      listed.unshift({ value: addressKey(address), label: addressLabel(address) });
    }
    return listed;
  }, [places, address, deprecations]);
  const byKey = useMemo(() => new Map([...places, ...(address ? [address] : [])].map((place) => [addressKey(place), place])), [places, address]);
  return (
    <Select
      size="xs"
      searchable
      aria-label={label}
      placeholder="pick a value of the session"
      data={options}
      value={address ? addressKey(address) : null}
      onChange={(key) => {
        const picked = key ? byKey.get(key) : undefined;
        if (picked) onPick(picked);
      }}
      miw={260}
    />
  );
}

/** What the session's places hold, as their schemas say (`PlaceAddress.field_schema`), by `addressKey`; and the
 * campaign the mission is in (its launches offered first where a checkpoint is chosen). */
export interface PlaceKinds {
  schemas: Map<string, Schema>;
  campaign: string | null;
  /** The places the session file leaves to its launch (`ask_at_launch`): each recipe gives them. */
  asked: MissionAddress[];
  /** What to do instead of each place whose key is deprecated, by `addressKey`. */
  deprecations: Map<string, string>;
}

/** What `places` hold (a session's, as the bridge lists them). */
export function placeKinds(places: Model<"PlaceAddress">[], campaign: string | null): PlaceKinds {
  const keyed = <T,>(of: (place: Model<"PlaceAddress">) => T | null | undefined) =>
    new Map(places.flatMap((place) => {
      const found = of(place);
      return found ? [[addressKey(place.address), found] as const] : [];
    }));
  return {
    campaign,
    schemas: keyed((place) => place.field_schema as Schema | null),
    deprecations: keyed((place) => place.deprecated),
    asked: places.filter((place) => place.asked).map((place) => place.address),
  };
}

/** A row's value (a vary row's values) as typed; a checkpoint place's chosen too (`ChooseCheckpoint`: a vary
 * row's several, an experiment each). */
function RowValue({ field, row, label, kinds, onValue }: {
  field: RowField; row: Record<string, unknown>; label: string; kinds: PlaceKinds; onValue: (value: unknown) => void;
}) {
  // Drawn again with what was chosen: the box keeps what is typed in it, not what the row holds.
  const [chosen, setChosen] = useState(0);
  const address = addressOfRow(row);
  const checkpoint = address !== null && isCheckpointField(kinds.schemas.get(addressKey(address)));
  const text = field === "vary" ? valuesText(row.values) : valueText(row.value);
  return (
    <>
      <TextInput
        key={chosen}
        size="xs"
        aria-label={label}
        placeholder={field === "vary" ? "1, 2, 3" : "value"}
        defaultValue={text}
        onChange={(event) => {
          const typed = event.currentTarget.value;
          onValue(field === "vary" ? valuesOf(typed) : valueOf(typed));
        }}
      />
      {checkpoint && (
        <ChooseCheckpoint address={label} current={field === "vary" ? "" : text} several={field === "vary"} campaign={kinds.campaign}
          onPick={(texts) => {
            onValue(field === "vary" ? texts : texts[0]);
            setChosen((count) => count + 1);
          }} />
      )}
    </>
  );
}

/** The rows of one kind (`field`) of the recipe `index` of the job `job` of a mission draft, changed by `change`. */
interface RowsOf {
  job: string;
  index: number;
  field: RowField;
  rows: Record<string, unknown>[];
  places: MissionAddress[];
  kinds: PlaceKinds;
  problems: Problem[];
  change: Change;
  /** They are named without their recipe and job (the only rows where they are shown). */
  plain?: boolean;
}

export function Rows({ job, index, field, rows, places, kinds, problems, change, plain = false }: RowsOf) {
  const what = field === "vary" ? "Vary" : "Override";
  // Whose rows they are, in their names: a recipe of a job; nothing where they are the only ones (`plain`).
  const [of, to] = plain ? ["", ""] : [` of recipe ${index + 1} in ${job}`, ` to recipe ${index + 1} in ${job}`];
  return (
    <Stack gap={4}>
      {rows.map((row, at) => {
        // Keyed by place and count: a row removed remounts those after it,
        // so a typed value never stays on another row.
        const name = `${at}:${rows.length}`;
        const address = addressOfRow(row);
        const deprecation = address && kinds.deprecations.get(addressKey(address));
        return (
          <Stack key={name} gap={2}>
            <Group gap="xs" wrap="nowrap">
              <AddressPicker
                places={places}
                address={address}
                deprecations={kinds.deprecations}
                label={`${what} ${at + 1}${of}: address`}
                onPick={(address) => change((mission) => withRowAddress(mission, job, index, field, at, address))}
              />
              <RowValue field={field} row={row} kinds={kinds}
                label={`${what} ${at + 1}${of}: ${field === "vary" ? "values" : "value"}`}
                onValue={(value) => change((mission) => withRowValue(mission, job, index, field, at, value))} />
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                aria-label={`Remove ${what.toLowerCase()} ${at + 1}${of}`}
                onClick={() => change((mission) => withRowRemoved(mission, job, index, field, at))}
              >
                ×
              </ActionIcon>
            </Group>
            {field === "overrides" && typeof row.value === "string" && <ReferenceNote text={row.value} />}
            {deprecation && <Text size="xs" c="orange">deprecated: {deprecation}</Text>}
            <Problems problems={problemsAt(problems, rowPlace(job, index, field, at), true)} />
          </Stack>
        );
      })}
      <Group>
        <Button size="compact-xs" variant="subtle" tt="none" onClick={() => change((mission) => withRowAdded(mission, job, index, field))}>
          Add {field === "vary" ? "a vary row" : "an override"}{to}
        </Button>
      </Group>
    </Stack>
  );
}

/** A recipe's overrides or vary rows, folded: open once it has one. */
export function OptionalRows({ job, index, field, rows, places, kinds, problems, change, plain }: RowsOf) {
  const [open, setOpen] = useState(rows.length > 0);
  // Its first row added from outside (a place asked at launch answered): shown.
  const any = rows.length > 0;
  useEffect(() => {
    if (any) setOpen(true);
  }, [any]);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{field === "vary" ? "Vary" : "Overrides"} ({rows.length} configured)</summary>
      <Text size="xs" c="dimmed">
        {field === "vary" ? "An experiment per combination of these values" : "Set in each experiment"}
      </Text>
      <Rows job={job} index={index} field={field} rows={rows} places={places} kinds={kinds} problems={problems} change={change} plain={plain} />
    </details>
  );
}
