/** A fold of a page: what most visits to it do not need, under one line (its title and what it holds) that opens
 * and closes it. Closed at first; opened, the browser remembers it (`useRemembered`); and it opens by itself while
 * something in it needs attention (`openFor`: what, said on its line), until it is closed against that. What it
 * holds is drawn only while it is open. */

import { Group, Paper, Stack, Text, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { type ReactNode, useId, useState } from "react";

import { useRemembered } from "./kept";

export function Fold({ title, holds, keptBy, openFor = null, children }: {
  title: string;
  /** What it holds, each in a word or two: said on its line. */
  holds: string[];
  /** What its being open is remembered by (one per kind of page: every page of the kind is looked at alike). */
  keptBy: string;
  /** What in it needs attention now (null: nothing): it opens for that by itself. */
  openFor?: string | null;
  children: ReactNode;
}) {
  const [remembered, setRemembered] = useRemembered<boolean>(`fold:${keptBy}`, false);
  // What it was last closed against: that does not open it again, something else does.
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const open = remembered || (openFor !== null && openFor !== closedFor);
  const content = useId();
  const held = useId();
  const toggle = () => {
    setRemembered(!open);
    setClosedFor(open ? openFor : null);
  };
  return (
    <Stack gap="sm">
      <Paper withBorder radius="md">
        <UnstyledButton w="100%" p="sm" aria-label={title} aria-expanded={open} aria-controls={open ? content : undefined}
          aria-describedby={held} onClick={toggle}>
          <Group gap="xs" wrap="nowrap" align="baseline">
            {open ? <IconChevronDown size={14} aria-hidden /> : <IconChevronRight size={14} aria-hidden />}
            <Text fw={600} style={{ flexShrink: 0 }}>{title}</Text>
            <Text id={held} size="sm" c="dimmed" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
              {openFor !== null && <Text span inherit fw={600} c="var(--mantine-color-text)" data-fold-reason>{openFor} · </Text>}
              {holds.join(" · ")}
            </Text>
          </Group>
        </UnstyledButton>
      </Paper>
      {open && <Stack id={content} component="section" aria-label={title}>{children}</Stack>}
    </Stack>
  );
}
