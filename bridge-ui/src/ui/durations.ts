/** Walltimes (`[D-]HH:MM:SS`) and amounts with a unit (`64G`, `120s`), as the
 * files write them. */

/** The seconds of a walltime; null: not one. */
export function walltimeSeconds(text: string): number | null {
  const match = /^(?:(\d+)-)?(\d{1,2}):(\d{2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number];
  if (minutes > 59 || seconds > 59) return null;
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

export interface WalltimeParts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export function walltimeParts(total: number): WalltimeParts {
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

/** The walltime of so many seconds; undefined for none. */
export function walltimeText(total: number): string | undefined {
  if (total <= 0) return undefined;
  const { days, hours, minutes, seconds } = walltimeParts(total);
  const clock = [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
  return days ? `${days}-${clock}` : clock;
}

/** `64G` as its number and unit (one of `units`); null: not written so. */
export function amountOf(text: string, units: readonly string[]): { amount: number; unit: string } | null {
  const match = /^(\d+)([A-Za-z]+)$/.exec(text.trim());
  return match && units.includes(match[2]!) ? { amount: Number(match[1]), unit: match[2]! } : null;
}
