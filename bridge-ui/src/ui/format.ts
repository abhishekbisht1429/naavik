/** How values read on screen: times, durations and free-form values. */

const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["second", 60],
  ["minute", 60],
  ["hour", 24],
  ["day", 30],
  ["month", 12],
  ["year", Infinity],
];

/** A time as "3 minutes ago" (relative to `now`); "" for none. */
export function ago(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  let amount = (new Date(iso).getTime() - now.getTime()) / 1000;
  if (Number.isNaN(amount)) return iso;
  for (const [unit, size] of STEPS) {
    if (Math.abs(amount) < size) return RELATIVE.format(Math.round(amount), unit);
    amount /= size;
  }
  return iso;
}

/** A time in full, the user's locale and zone (a tooltip beside `ago`). */
export function at(iso: string | null | undefined): string {
  if (!iso) return "";
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString();
}

/** Any value as one line of text: strings as they are, numbers in at most
 * 6 significant digits, the rest as JSON; "" for none. */
/** A number that is not finite, as said: "NaN", "+∞", "−∞". */
export function notFiniteText(value: number): string {
  return Number.isNaN(value) ? "NaN" : value > 0 ? "+∞" : "−∞";
}

export function valueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));
  return JSON.stringify(value);
}

/** A size in bytes as people read it (1024 a step): "512 B", "3.4 MiB". */
export function size(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (Math.abs(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** How a setting's value is said, and compared. */
export function settingText(value: unknown): string {
  if (value === undefined) return "not set";
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return valueText(value) || String(value);
}

/** Each of `names` (dotted settings: `probe.head.depth`) by its shortest tail no other of them ends in
 * (`depth`, or `head.depth` beside `tail.depth`). */
export function shortestNames(names: readonly string[]): Map<string, string> {
  const distinct = [...new Set(names)];
  const parts = distinct.map((name) => name.split(/[.:]/).filter(Boolean));
  // How many of the names end so (each ending once a name: endings of different lengths never read alike).
  const endings = new Map<string, number>();
  for (const own of parts) {
    for (let taken = 1; taken <= own.length; taken += 1) {
      const ending = own.slice(-taken).join(".");
      endings.set(ending, (endings.get(ending) ?? 0) + 1);
    }
  }
  return new Map(distinct.map((name, index) => {
    const own = parts[index]!;
    let taken = 1;
    while (taken < own.length && endings.get(own.slice(-taken).join("."))! > 1) taken += 1;
    return [name, own.length ? own.slice(-taken).join(".") : name];
  }));
}
