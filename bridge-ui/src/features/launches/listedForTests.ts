/** Tests only: a listed experiment with its `settings` as the core names them (`reporting.sessions.variant_label`:
 * `component:a.b.c`, or `a.b.c`), from its variant and what it fixed, as the bridge gives them. */

import type { Listed } from "./checkpointSelection";

type Entry = { address: { component?: string; path: string[] }; value: unknown };
type Experiment = Listed["experiments"][number];

const label = ({ component, path }: Entry["address"]) => (component ? `${component}:${path.join(".")}` : path.join("."));

export function withSettings(item: Omit<Experiment, "settings">, fixed: object[] = []): Experiment {
  return { ...item, settings: [...item.variant, ...fixed].map((entry) => ({ label: label((entry as Entry).address), value: (entry as Entry).value })) };
}
