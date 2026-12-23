/** A setting's value changed, as rows show it: `as written → now`, each in short (`shortText`), the whole on hover. */

import { shortText, valueText } from "./overview";

interface Value { value?: unknown; present: boolean }

export function ValueChange({ written, value, text = valueText }: {
  written: Value; value: Value;
  /** How a value is written (default `valueText`; the overview's `valueNames`, which names checkpoints' paths). */
  text?: (value: unknown, present?: boolean) => string;
}) {
  const [from, to] = [text(written.value, written.present), text(value.value, value.present)];
  const whole = `${from} → ${to}`;
  return (
    <span className="mo-mono mo-change" title={shortText(from) !== from || shortText(to) !== to ? whole : undefined}>
      {shortText(from)} → {shortText(to)}
    </span>
  );
}
