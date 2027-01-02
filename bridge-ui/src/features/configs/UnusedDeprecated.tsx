/** The deprecated settings a component still takes and this config does not set, folded: there to be found, not offered. */

import { Stack, Text } from "@mantine/core";

import type { Schema } from "./session";

export function UnusedDeprecated({ schema, set }: {
  schema: Schema | undefined;
  /** Whether the config sets a key. */
  set: (key: string) => boolean;
}) {
  const unused = Object.entries(schema?.properties ?? {}).filter(([key, field]) => field.deprecated && !set(key));
  if (unused.length === 0) return null;
  return (
    <details>
      <summary>
        <Text span size="xs" c="dimmed">{unused.length} deprecated setting{unused.length === 1 ? "" : "s"}, not used here</Text>
      </summary>
      <Stack gap={2} pl="md" pt={4} role="group" aria-label="Deprecated settings not used here">
        {unused.map(([key, field]) => (
          <Text key={key} size="xs" c="dimmed">
            <Text span size="xs" ff="monospace">{key}</Text>{field["x-naavik-deprecation"] && `: ${field["x-naavik-deprecation"]}`}
          </Text>
        ))}
      </Stack>
    </details>
  );
}
