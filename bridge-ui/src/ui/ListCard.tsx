/** A card in a list of cards, its parts in rows: its head (what it is) with what is said about it on
 * the right, its content, its actions, and what was asked for below. `tone`: the colour of its kind
 * (theme.css `data-tone`). */

import { Box, Group, Paper, Stack, Text, Tooltip } from "@mantine/core";
import type { ReactNode } from "react";

export function ListCard({ label, tone, head, meta, children, actions, below }: {
  /** Its accessible name. */
  label: string;
  tone?: "primary" | "highlight" | "violet" | "first-accent" | "second-accent" | "blended-accents";
  head: ReactNode;
  /** Beside its head, on the right: when it changed, say. */
  meta?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
}) {
  return (
    <Paper withBorder p="sm" radius="md" aria-label={label} data-tone={tone}>
      <Stack gap={8}>
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
          <Box style={{ flex: 1, minWidth: 0 }}>{head}</Box>
          {meta && <Box style={{ flexShrink: 0 }}>{meta}</Box>}
        </Group>
        {children}
        {actions && <Group gap="xs">{actions}</Group>}
        {below}
      </Stack>
    </Paper>
  );
}

/** A part of a card under a small title (its components, the files it uses). */
export function CardSection({ title, hint, children }: {
  title: string;
  /** What the title means, on hover. */
  hint?: string;
  children: ReactNode;
}) {
  const heading = (
    <Text size="10px" fw={600} c="dimmed" tt="uppercase" w="fit-content"
      style={{ letterSpacing: "0.08em", cursor: hint ? "help" : undefined, borderBottom: hint ? "1px dotted" : undefined }}>
      {title}
    </Text>
  );
  return (
    <Stack gap={2}>
      {hint ? <Tooltip label={hint}>{heading}</Tooltip> : heading}
      {children}
    </Stack>
  );
}
