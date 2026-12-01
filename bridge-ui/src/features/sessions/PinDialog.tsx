/** An input pin clicked on the canvas (edit mode): what it takes, what
 * fills it now and why, and what may fill it -- a component of the session
 * of its category (for this component only, or, unless the dependency is
 * local, for every component through the role of its name), a new one
 * inserted and wired at once, or as the session says again (Unwire). */

import { Badge, Button, Group, Modal, Stack, Table, Text } from "@mantine/core";

import { describePin, type Pin, type Wiring } from "./wiring";

export function PinDialog({ consumer, pin, wiring, onWire, onBindRole, onUnwire, onInsert, onClose }: {
  consumer: string;
  pin: Pin;
  wiring: Wiring;
  /** Wired to `filler` for this component only. */
  onWire: (filler: string) => void;
  /** Filled by `filler` for every component, through the role of the pin's name. */
  onBindRole: (filler: string) => void;
  /** This component's own wiring taken away. */
  onUnwire: () => void;
  /** A new component of the pin's category inserted and wired here. */
  onInsert: () => void;
  onClose: () => void;
}) {
  const fitting = [...wiring.categories].filter(([instance, category]) => category === pin.category && instance !== consumer)
    .map(([instance]) => instance).sort();
  return (
    <Modal opened onClose={onClose} title={`${consumer} needs ${pin.name}`} size="lg">
      <Stack gap="sm">
        <Group gap={6}>
          <Badge variant="light">{pin.category}</Badge>
          {pin.local && <Badge variant="outline" title="Wired only here: never by a role">local</Badge>}
          {pin.role && <Badge variant="light" color="cyan">role {pin.role}</Badge>}
        </Group>
        {pin.description && <Text size="sm">{pin.description}</Text>}
        <Text size="sm" c={pin.state === "unfilled" ? "red" : undefined}>
          Now: {describePin(pin)}
          {pin.state === "unfilled" ? " -- the session refuses to build until something does." : "."}
        </Text>
        <Text size="sm" fw={600}>
          Any {pin.category} can fill it:
        </Text>
        {fitting.length === 0 ? (
          <Text size="sm" c="dimmed">no {pin.category} in the session yet</Text>
        ) : (
          <Table withRowBorders={false} verticalSpacing={2} aria-label="What may fill it">
            <Table.Tbody>
              {fitting.map((instance) => (
                <Table.Tr key={instance}>
                  <Table.Td>
                    <Text size="sm" ff="monospace" fw={instance === pin.filler ? 700 : 400}>{instance}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Group gap={4} justify="flex-end" wrap="nowrap">
                      <Button size="compact-xs" variant="light" onClick={() => onWire(instance)}
                        disabled={pin.state === "wired" && pin.filler === instance}>
                        This component only
                      </Button>
                      {!pin.local && (
                        <Button size="compact-xs" variant="light" color="cyan" onClick={() => onBindRole(instance)}
                          title={`role_bindings.${pin.name}: every component needing ${pin.name}`}>
                          Every component
                        </Button>
                      )}
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        <Group justify="space-between">
          <Button size="xs" variant="default" onClick={onInsert}>
            Insert a new {pin.category}...
          </Button>
          {pin.state === "wired" && (
            <Button size="xs" variant="subtle" color="red" onClick={onUnwire}>
              Unwire (as the session says)
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
