/** The config an imported component is restored with, read-only: what its checkpoint recorded, then the fields that
 * leaves at their default. */

import { Stack, Table, Text } from "@mantine/core";

import type { Schema } from "../configs/session";

const said = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

export function ImportedConfig({ config, schema }: {
  /** As recorded; none: the checkpoint does not tell it here. */
  config: Record<string, unknown> | null | undefined;
  schema: Schema | undefined;
}) {
  if (!config) return <Text size="sm" c="dimmed">The config it was saved with could not be read from the checkpoint here.</Text>;
  const rows = [
    ...Object.entries(config).map(([key, value]) => ({ key, value, byDefault: false })),
    ...Object.entries(schema?.properties ?? {}).filter(([key, field]) => !(key in config) && field.default !== undefined)
      .map(([key, field]) => ({ key, value: field.default, byDefault: true })),
  ];
  return (
    <Stack gap={4}>
      <Text size="sm" fw={600}>Config from the checkpoint (read-only)</Text>
      {rows.length === 0 ? <Text size="sm" c="dimmed">It was saved with no config values.</Text> : (
        <Table withRowBorders={false} verticalSpacing={2} aria-label="Config from the checkpoint">
          <Table.Tbody>
            {rows.map(({ key, value, byDefault }) => (
              <Table.Tr key={key} title={schema?.properties?.[key]?.description}>
                <Table.Td style={{ width: "40%", verticalAlign: "top" }}><Text size="xs" ff="monospace">{key}</Text></Table.Td>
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
    </Stack>
  );
}
