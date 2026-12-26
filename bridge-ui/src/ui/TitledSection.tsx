/** A part of a page under its own title, in a bordered box: named by its title, with what is said or offered
 * beside it (`aside`) at the title's right. */

import { Group, Paper, Stack, Title } from "@mantine/core";
import { type ReactNode, useId } from "react";

export function TitledSection({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const heading = useId();
  return (
    <Paper component="section" withBorder p="md" radius="md" aria-labelledby={heading}>
      <Stack gap="xs">
        <Group gap="sm" justify="space-between" align="baseline">
          <Title id={heading} order={4}>{title}</Title>
          {aside}
        </Group>
        {children}
      </Stack>
    </Paper>
  );
}
