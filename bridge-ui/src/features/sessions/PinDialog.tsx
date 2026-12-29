/** An input pin clicked on the canvas: what it takes, what
 * fills it now and why, and what may fill it -- first, when nothing does, the
 * component of its name the session has no entry for (added, it fills the pin
 * by its name); a component of the session of its category (for this
 * component only, or, unless the dependency is local, for every component
 * through the role of its name), a new one inserted and wired at once, or as
 * the session says again (Unwire). */

import { Button, Code, Group, Modal, Paper, Stack, Table, Text } from "@mantine/core";

import { ActionGlyph } from "../../ui/actionIcons";
import { describePin, type Pin, type Wiring } from "./wiring";

export function PinDialog({ consumer, pin, wiring, named, onAddNamed, onWire, onBindRole, onUnwire, onInsert, onClose,
  fragment = false }: {
  consumer: string;
  pin: Pin;
  wiring: Wiring;
  /** The registered component of the pin's name, when the session has no entry for it: `needs`, the
   * fields its config must give (it is not added by itself). */
  named?: { component: string; needs: string[] };
  /** Its entry added (and its card opened to fill it in). */
  onAddNamed?: () => void;
  /** Wired to `filler` for this component only. */
  onWire: (filler: string) => void;
  /** Filled by `filler` for every component, through the role of the pin's name. */
  onBindRole?: (filler: string) => void;
  /** This component's own wiring taken away. */
  onUnwire: () => void;
  /** A new component of the pin's category inserted and wired here. */
  onInsert?: () => void;
  fragment?: boolean;
  onClose: () => void;
}) {
  const fitting = [...wiring.categories].filter(([instance, category]) => category === pin.category && instance !== consumer)
    .map(([instance]) => instance).sort();
  return (
    <Modal opened onClose={onClose} title={<span aria-label={`${consumer} needs ${pin.name}`}>{pin.name}</span>} size="lg">
      <Stack gap="sm">
        <Text size="sm">{consumer} needs this {pin.category}{pin.asksRole ? " role" : ""}.</Text>
        {pin.description && <Text size="sm">{pin.description}</Text>}
        <Paper withBorder p="sm" style={{ borderColor: pin.state === "unfilled" ? "var(--mantine-color-red-6)" : undefined }}>
          <Text size="xs" fw={700} c="dimmed">CURRENT STATUS</Text>
          <Text size="sm" c={pin.state === "unfilled" ? "red" : undefined}>{describePin(pin)}</Text>
          {pin.state === "unfilled" && <Text size="xs">{fragment
            ? "The consuming session can supply this input." : "Choose a component before launching."}</Text>}
        </Paper>
        <Text size="sm" fw={600}>Who can fill it</Text>
        {named && onAddNamed && (
          <Paper withBorder p="sm" aria-label={`Add ${named.component}`}>
            <Group justify="space-between" wrap="nowrap" gap="sm">
              <Stack gap={2}>
                <Text size="sm"><Text span ff="monospace" fw={700}>{named.component}</Text> fills it by its name, once the
                  session has an entry for it.</Text>
                <Text size="xs" c="dimmed">
                  {named.needs.length > 0
                    ? <>Its config needs {named.needs.map((field, index) => (
                        <span key={field}>{index > 0 && ", "}<Code>{field}</Code></span>))}: its card opens to set them.</>
                    : "Its card opens to set it up."}
                </Text>
              </Stack>
              <Button size="compact-sm" onClick={onAddNamed}>Add {named.component}</Button>
            </Group>
          </Paper>
        )}
        {onBindRole && <Text size="xs" c="dimmed">Use here changes only {consumer}. {!pin.local && "Use everywhere fills this dependency wherever it is needed."}</Text>}
        {fitting.length === 0 ? (
          <Text size="sm" c="dimmed">No {pin.category} available in {fragment ? "this file" : "this session"}.</Text>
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
                      <Button size="compact-xs" variant="light" onClick={() => onWire(instance)} aria-label="This component only"
                        disabled={pin.state === "wired" && pin.filler === instance}>
                        Use here
                      </Button>
                      {!pin.local && onBindRole && (
                        <Button size="compact-xs" variant="light" color="cyan" onClick={() => onBindRole(instance)}
                          aria-label="Every component"
                          title={`role_bindings.${pin.name}: every component needing ${pin.name}`}>
                          Use everywhere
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
          {onInsert && <Button size="xs" variant="filled" color="blue" leftSection={<ActionGlyph action="insert" />} onClick={onInsert}>
            Insert a new {pin.category}...
          </Button>}
          {pin.state === "wired" && (
            <Button size="xs" variant="subtle" color="red" onClick={onUnwire}>
              {fragment ? "Use consuming session" : "Use session default"}
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
