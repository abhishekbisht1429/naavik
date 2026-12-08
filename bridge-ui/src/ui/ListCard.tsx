/** A card in a list of cards, as wide as the list: its head (what it is) on the left, its content
 * in the middle, its actions on the right, and what was asked for below; in a narrow list the
 * parts wrap under each other. */

import { Box, Group, Paper, Stack } from "@mantine/core";
import type { ReactNode } from "react";

export function ListCard({ label, head, children, actions, below }: {
  /** Its accessible name. */
  label: string;
  head: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
}) {
  return (
    <Paper withBorder p="sm" radius="md" aria-label={label}>
      <Group align="flex-start" gap="md" wrap="wrap">
        <Box style={{ flex: "0 1 260px", minWidth: 0 }}>{head}</Box>
        <Box style={{ flex: "1 1 300px", minWidth: 0 }}>{children}</Box>
        {actions && <Stack gap={4} align="flex-end" style={{ flex: "0 0 auto", marginLeft: "auto" }}>{actions}</Stack>}
      </Group>
      {below && <Box mt="xs" pt="xs" style={{ borderTop: "1px solid var(--mantine-color-default-border)" }}>{below}</Box>}
    </Paper>
  );
}
