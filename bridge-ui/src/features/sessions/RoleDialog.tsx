/** A role of the canvas, opened from its card: what it is, what needs it,
 * what fills it now, and what may fill it -- a component of the session of
 * its category (a card each, a click fills it), or a new one inserted
 * (`role_bindings`, for every component needing it); or nothing, unbound. */

import { Badge, Button, Group, Modal, Paper, ScrollArea, SimpleGrid, Stack, Text, TextInput } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { ChoiceCard } from "./ChoiceCard";
import type { Wiring } from "./wiring";

/** From how many components on they are searched. */
const SEARCHED_FROM = 7;

export function RoleDialog({ role, wiring, describe, onFill, onUnbind, onInsert, onClose }: {
  role: string;
  wiring: Wiring;
  /** What an instance of the session is: its registered component and what that does. */
  describe: (instance: string) => { component: string; summary?: string | null } | undefined;
  /** Filled by `filler`, for every component needing it. */
  onFill: (filler: string) => void;
  /** Bound to nothing. */
  onUnbind: () => void;
  /** A new component of its category inserted to fill it. */
  onInsert: () => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const object = wiring.roles.find((item) => item.name === role);
  if (!object) return null;
  const needing = [...wiring.pins].filter(([, pins]) => pins.some((pin) => pin.role === role)).map(([consumer]) => consumer).sort();
  const fitting = [...wiring.categories].filter(([, category]) => category === object.category)
    .map(([instance]) => ({ instance, is: describe(instance), fills: wiring.roles.filter((each) => each.name !== role && each.filler === instance).map((each) => each.name) }))
    .sort((a, b) => Number(b.instance === object.filler) - Number(a.instance === object.filler) || a.instance.localeCompare(b.instance));
  const words = search.trim().toLowerCase();
  const found = fitting.filter(({ instance, is }) => `${instance} ${is?.component ?? ""} ${is?.summary ?? ""}`.toLowerCase().includes(words));
  return (
    <Modal opened onClose={onClose} title={`Role ${role}`} size="xl">
      <Stack gap="sm">
        <Group gap={6}>
          <Badge variant="light">{object.category}</Badge>
          <Badge variant="light" color="cyan">role</Badge>
          {needing.length > 0 && <Text size="sm">Needed by: {needing.join(", ")}</Text>}
        </Group>
        {object.description && <Text size="sm">{object.description}</Text>}
        <Paper withBorder p="xs" style={{ borderColor: object.filler ? undefined : "var(--mantine-color-red-6)" }}>
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm" c={object.filler ? undefined : "red"}>
              Current: {object.filler ? `filled by ${object.filler}${object.bound ? "" : ", by its name"}.` : "nothing fills it yet. Choose a component before launching."}
            </Text>
            {object.bound && <Button size="compact-xs" variant="subtle" color="red" style={{ flex: "none" }} onClick={onUnbind}
              title={`Take role_bindings.${role} out of the session`}>Unbind</Button>}
          </Group>
        </Paper>
        <Text size="sm" fw={600}>Any {object.category} of the session can fill it:</Text>
        {fitting.length >= SEARCHED_FROM && (
          <TextInput size="xs" data-autofocus aria-label="Search the session's components" placeholder="Search by name or what it does"
            value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
        )}
        <ScrollArea.Autosize mah="50vh">
          <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="xs" aria-label="What may fill it">
            {found.map(({ instance, is, fills }) => (
              <ChoiceCard key={instance} label={`Fill ${role} with ${instance}`} name={instance} chosen={instance === object.filler}
                under={is && is.component !== instance ? is.component : undefined} summary={is?.summary} category={object.category}
                badge={instance === object.filler ? <Badge size="xs" color="cyan">current</Badge>
                  : fills.length > 0 ? <Badge size="xs" variant="light" color="gray" tt="none">fills {fills.join(", ")}</Badge> : undefined}
                onClick={() => (instance === object.filler ? onClose() : onFill(instance))} />
            ))}
          </SimpleGrid>
          {found.length === 0 && <Text size="sm" c="dimmed">{fitting.length ? "nothing matches" : `no ${object.category} in the session yet`}</Text>}
        </ScrollArea.Autosize>
        <Group justify="space-between">
          <Button size="xs" variant="default" leftSection={<ActionGlyph action="insert" />} onClick={onInsert}>Insert a new {object.category}...</Button>
          <Button size="xs" variant="default" onClick={onClose}>Close</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
