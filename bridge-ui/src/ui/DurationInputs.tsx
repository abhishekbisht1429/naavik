/** Inputs for a time limit and for an amount with a unit, instead of their
 * text. A value written some other way (by hand) is shown, and changed, as
 * its text, never hidden. */

import { Button, Group, Input, NumberInput, Select, TextInput } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { amountOf, walltimeParts, walltimeSeconds, walltimeText } from "./durations";

interface Field {
  label: string;
  description?: ReactNode;
  required?: boolean;
  error?: ReactNode;
  /** The value as the file writes it; null: none. */
  value: string | null;
  /** undefined: none. */
  onChange: (value: string | undefined) => void;
}

export const MEMORY_UNITS = { M: "MiB", G: "GiB", T: "TiB" };

/** A count, with a text fallback for values written by hand. */
export function CountInput({ label, description, required, error, placeholder, min, value, onChange }: {
  label: string;
  description?: ReactNode;
  required?: boolean;
  error?: ReactNode;
  placeholder?: string;
  min: number;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const shared = { size: "xs", label, description, withAsterisk: required, error } as const;
  if (value !== undefined && typeof value !== "number") {
    return <TextInput {...shared} value={String(value ?? "")} onChange={(event) => onChange(event.currentTarget.value || undefined)} />;
  }
  return (
    <NumberInput
      {...shared}
      placeholder={placeholder}
      min={min}
      allowDecimal={false}
      allowNegative={false}
      value={value ?? ""}
      onChange={(next) => onChange(typeof next === "number" ? next : undefined)}
    />
  );
}

function AsText({ label, description, required, error, value, onChange }: Field) {
  return (
    <TextInput
      size="xs"
      label={label}
      description={description}
      withAsterisk={required}
      error={error}
      value={value ?? ""}
      onChange={(event) => onChange(event.currentTarget.value || undefined)}
    />
  );
}

const QUICK: [string, number][] = [["15 min", 900], ["1 h", 3600], ["4 h", 14400], ["12 h", 43200], ["1 day", 86400], ["2 days", 172800]];
const PARTS = [["days", "days", 86400], ["hours", "hours", 3600], ["minutes", "min", 60], ["seconds", "s", 1]] as const;

type Typed = Record<(typeof PARTS)[number][0], number | "">;

function typedOf(value: string | null): Typed {
  const total = value === null ? 0 : (walltimeSeconds(value) ?? 0);
  if (total === 0) return { days: "", hours: "", minutes: "", seconds: "" };
  const parts = walltimeParts(total);
  return { ...parts, days: parts.days || "", seconds: parts.seconds || "" };
}

const totalOf = (typed: Typed) => PARTS.reduce((sum, [part, , seconds]) => sum + Number(typed[part] || 0) * seconds, 0);

/** A time limit as days, hours and minutes (and seconds, when it has some),
 * or one of the usual ones; `unlimited`: what leaving it empty means. */
export function WalltimeInput({ unlimited, ...field }: Field & { unlimited?: string }) {
  const { label, description, required, error, value, onChange } = field;
  const [typed, setTyped] = useState(() => typedOf(value));
  // Written elsewhere than here (another value opened): shown instead.
  const total = value === null ? 0 : walltimeSeconds(value);
  if (total === null) return <AsText {...field} error={error ?? "not a time limit: [days-]HH:MM:SS"} />;
  const shown = totalOf(typed) === total ? typed : typedOf(value);
  const change = (next: Typed) => {
    setTyped(next);
    onChange(walltimeText(totalOf(next)));
  };
  return (
    <Input.Wrapper size="xs" label={label} description={description} withAsterisk={required} error={error} labelElement="div">
      <Group gap={6} role="group" aria-label={label} wrap="wrap" mt={4}>
        {PARTS.filter(([part]) => part !== "seconds" || shown.seconds !== "").map(([part, unit]) => (
          <NumberInput
            key={part}
            size="xs"
            w={part === "days" ? 92 : 86}
            aria-label={`${label}: ${part}`}
            suffix={` ${unit}`}
            placeholder={`0 ${unit}`}
            min={0}
            allowDecimal={false}
            allowNegative={false}
            value={shown[part]}
            onChange={(next) => change({ ...shown, [part]: typeof next === "number" ? next : "" })}
          />
        ))}
        {total > 0 ? (
          <Button size="compact-xs" variant="subtle" color="gray" onClick={() => change({ days: "", hours: "", minutes: "", seconds: "" })}>
            Clear
          </Button>
        ) : (
          unlimited && <Input.Description>{unlimited}</Input.Description>
        )}
      </Group>
      <Group gap={4} mt={4} wrap="wrap">
        {QUICK.map(([text, seconds]) => (
          <Button
            key={text}
            size="compact-xs"
            tt="none"
            variant={total === seconds ? "filled" : "light"}
            aria-label={`${label}: ${text}`}
            onClick={() => change(typedOf(walltimeText(seconds)!))}
          >
            {text}
          </Button>
        ))}
      </Group>
    </Input.Wrapper>
  );
}

/** A whole number with its unit (`units`: as written, and as people say it). */
export function AmountInput({ units, placeholder, initialUnit, bareUnit, min = 1, ...field }: Field & {
  units: Record<string, string>;
  placeholder?: string;
  initialUnit: string;
  /** The selector's unit for a bare number written in the file. */
  bareUnit?: string;
  min?: number;
}) {
  const { label, description, required, error, value, onChange } = field;
  const [unit, setUnit] = useState(initialUnit);
  const found = value === null ? null : amountOf(value, bareUnit ? ["", ...Object.keys(units)] : Object.keys(units));
  if (value !== null && found === null) return <AsText {...field} />;
  const current = found ? found.unit || bareUnit || unit : unit;
  const writtenUnit = (selected: string) => selected === bareUnit ? "" : selected;
  return (
    <Input.Wrapper size="xs" label={label} description={description} withAsterisk={required} error={error} labelElement="div">
      <Group gap={6} role="group" aria-label={label} wrap="nowrap" mt={4}>
        <NumberInput
          size="xs"
          w={90}
          aria-label={`${label}: amount`}
          placeholder={!bareUnit || current === initialUnit ? placeholder : undefined}
          min={min}
          allowDecimal={false}
          allowNegative={false}
          value={found?.amount ?? ""}
          onChange={(next) => onChange(typeof next === "number" ? `${next}${writtenUnit(current)}` : undefined)}
        />
        <Select
          size="xs"
          w={100}
          aria-label={`${label}: unit`}
          allowDeselect={false}
          data={Object.entries(units).map(([written, said]) => ({ value: written, label: said }))}
          value={current}
          onChange={(next) => {
            if (!next) return;
            setUnit(next);
            if (found) onChange(`${found.amount}${writtenUnit(next)}`);
          }}
        />
      </Group>
    </Input.Wrapper>
  );
}
