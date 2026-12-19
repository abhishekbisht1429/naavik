/** Data shown as text only (never as HTML): a record, a config, a value.
 * Objects are shown as indented JSON. */

import { Code, ScrollArea, Text } from "@mantine/core";

export function TextBlock({ value, empty = "none", maxHeight = 480 }: { value: unknown; empty?: string; maxHeight?: number }) {
  if (value === null || value === undefined) {
    return (
      <Text size="sm" c="dimmed">
        {empty}
      </Text>
    );
  }
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <ScrollArea.Autosize mah={maxHeight}>
      <Code block>{text}</Code>
    </ScrollArea.Autosize>
  );
}
