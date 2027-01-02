/** The config an imported component is restored with, read-only: what its checkpoint recorded, then the fields that
 * leaves at their default; the deprecated ones among them marked. */

import { Badge, Group, Stack, Table, Text } from "@mantine/core";

import type { Schema } from "../configs/session";
import { UnusedDeprecated } from "../configs/UnusedDeprecated";

const said = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

export function ImportedConfig({ config, schema, deprecations = [] }: {
  /** As recorded; none: the checkpoint does not tell it here. */
  config: Record<string, unknown> | null | undefined;
  schema: Schema | undefined;
  /** Each deprecated key it was saved with (inside a value too), and what to do instead. */
  deprecations?: string[];
}) {
  if (!config) return <Text size="sm" c="dimmed">The config it was saved with could not be read from the checkpoint here.</Text>;
  const rows = [
    ...Object.entries(config).map(([key, value]) => ({ key, value, byDefault: false })),
    ...Object.entries(schema?.properties ?? {}).filter(([key, field]) => !(key in config) && field.default !== undefined && !field.deprecated)
      .map(([key, field]) => ({ key, value: field.default, byDefault: true })),
  ];
  return (
    <Stack gap={4}>
      <Text size="sm" fw={600}>Config from the checkpoint (read-only)</Text>
      {deprecations.length > 0 && (
        <Stack gap={2} pl={8} role="group" aria-label="Deprecated settings it was saved with"
          style={{ borderLeft: "3px solid var(--mantine-color-orange-6)" }}>
          {deprecations.map((deprecation) => <Text key={deprecation} size="xs">{deprecation}</Text>)}
          <Text size="xs" c="dimmed">
            {deprecations.length === 1 ? "It was saved in the checkpoint, so it cannot be changed here. It still works."
              : "They were saved in the checkpoint, so they cannot be changed here. They still work."}
          </Text>
        </Stack>
      )}
      {rows.length === 0 ? <Text size="sm" c="dimmed">It was saved with no config values.</Text> : (
        <Table withRowBorders={false} verticalSpacing={2} aria-label="Config from the checkpoint">
          <Table.Tbody>
            {rows.map(({ key, value, byDefault }) => (
              <Table.Tr key={key} title={schema?.properties?.[key]?.description}>
                <Table.Td style={{ width: "40%", verticalAlign: "top" }}>
                  <Group gap={6}>
                    <Text size="xs" ff="monospace">{key}</Text>
                    {schema?.properties?.[key]?.deprecated && <Badge size="xs" color="orange" variant="light" tt="none">deprecated</Badge>}
                  </Group>
                </Table.Td>
                <Table.Td>
                  <Text size="xs" ff="monospace" c={byDefault ? "dimmed" : undefined} style={{ overflowWrap: "anywhere" }}>
                    {said(value)}{byDefault && " (default)"}
                  </Text>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <UnusedDeprecated schema={schema} set={(key) => key in config} />
    </Stack>
  );
}
