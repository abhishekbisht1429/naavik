/** A component to choose, as a card: its name (whole, on as many lines as it takes) and what it does. Of the insert
 * picker (a registered component) and of a role's dialog (a component of the session). */

import { Group, Paper, Text, UnstyledButton } from "@mantine/core";
import type { ReactNode } from "react";

import { CATEGORY_COLOURS } from "../../ui/theme";
import type { Category } from "./wiring";

export function ChoiceCard({ label, name, under, summary, category, chosen, badge, onClick, onDoubleClick }: {
  /** What choosing it is called, to a screen reader. */
  label: string;
  name: string;
  /** Under its name (what it is an instance of, say). */
  under?: string;
  summary?: string | null;
  category: Category;
  chosen: boolean;
  /** Beside its name (where it comes from, say). */
  badge?: ReactNode;
  onClick: () => void;
  onDoubleClick?: () => void;
}) {
  return (
    <UnstyledButton onClick={onClick} onDoubleClick={onDoubleClick} aria-label={label} aria-pressed={chosen}>
      <Paper withBorder p="xs" h="100%" style={{ borderColor: chosen ? `var(--neon-contrast, var(--mantine-color-${CATEGORY_COLOURS[category]}-5))` : undefined,
        borderWidth: chosen ? 2 : 1 }}>
        <Group gap={6} justify="space-between" wrap="nowrap" align="flex-start">
          <Text size="sm" ff="monospace" fw={600} style={{ overflowWrap: "anywhere" }}>{name}</Text>
          {badge && <div style={{ flex: "none" }}>{badge}</div>}
        </Group>
        {under && <Text size="xs" ff="monospace" c="dimmed" style={{ overflowWrap: "anywhere" }}>{under}</Text>}
        <Text size="xs" c="dimmed" lineClamp={3} mt={4}>{summary ?? ""}</Text>
      </Paper>
    </UnstyledButton>
  );
}
