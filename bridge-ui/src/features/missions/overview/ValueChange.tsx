/** A setting's value changed, as rows show it: `as written → now`, each in short (`shortText`), the whole on hover. */

import { shortText, valueText } from "./overview";

interface Value { value?: unknown; present: boolean }

export function ValueChange({ written, value }: { written: Value; value: Value }) {
  const [from, to] = [valueText(written.value, written.present), valueText(value.value, value.present)];
  const whole = `${from} → ${to}`;
  return (
    <span className="mo-mono mo-change" title={shortText(from) !== from || shortText(to) !== to ? whole : undefined}>
      {shortText(from)} → {shortText(to)}
    </span>
  );
}
