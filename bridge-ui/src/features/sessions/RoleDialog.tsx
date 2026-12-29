/** A role clicked on the canvas: what it is, what needs it, what fills it
 * now, and what may fill it -- a component of the session of its category,
 * or a new one inserted (`role_bindings`, for every component needing it). */

import { Badge, Button, Group, Modal, Stack, Table, Text } from "@mantine/core";

import { ActionGlyph } from "../../ui/actionIcons";
import type { Wiring } from "./wiring";

export function RoleDialog({ role, wiring, onFill, onInsert, onClose }: {
  role: string;
  wiring: Wiring;
  /** Filled by `filler`, for every component needing it. */
  onFill: (filler: string) => void;
  /** A new component of its category inserted to fill it. */
  onInsert: () => void;
  onClose: () => void;
}) {
  const object = wiring.roles.find((item) => item.name === role);
  if (!object) return null;
  const needing = [...wiring.pins].filter(([, pins]) => pins.some((pin) => pin.role === role)).map(([consumer]) => consumer).sort();
  const fitting = [...wiring.categories].filter(([, category]) => category === object.category).map(([instance]) => instance).sort();
  return (
    <Modal opened onClose={onClose} title={`Role ${role}`} size="lg">
      <Stack gap="sm">
        <Group gap={6}>
          <Badge variant="light">{object.category}</Badge>
          <Badge variant="light" color="cyan">role</Badge>
        </Group>
        {object.description && <Text size="sm">{object.description}</Text>}
        {needing.length > 0 && <Text size="sm">Needed by: {needing.join(", ")}</Text>}
        <Text size="sm" c={object.filler ? undefined : "red"}>
          Current: {object.filler ? `filled by ${object.filler}.` : "nothing fills it yet. Choose a component before launching."}
        </Text>
        <Text size="sm" fw={600}>Any {object.category} can fill it:</Text>
        {fitting.length === 0 ? (
          <Text size="sm" c="dimmed">no {object.category} in the session yet</Text>
        ) : (
          <Table withRowBorders={false} verticalSpacing={2} aria-label="What may fill it">
            <Table.Tbody>
              {fitting.map((instance) => (
                <Table.Tr key={instance}>
                  <Table.Td>
                    <Text size="sm" ff="monospace" fw={instance === object.filler ? 700 : 400}>{instance}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Group justify="flex-end">
                      <Button size="compact-xs" variant="light" color="cyan" onClick={() => onFill(instance)}
                        disabled={instance === object.filler} title={`role_bindings.${role}: every component needing ${role}`}
                        aria-label={`Fill ${role} with ${instance}`}>
                        Fill it
                      </Button>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        <Group justify="space-between">
          <Button size="xs" variant="default" leftSection={<ActionGlyph action="insert" />} onClick={onInsert}>Insert a new {object.category}...</Button>
          <Button size="xs" onClick={onClose}>Done</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
