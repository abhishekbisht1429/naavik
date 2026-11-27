/** Add a component from the catalog: searched by name and summary, put at
 * the session's top level (an edit adds a component only there) under an
 * instance name that no component of the session has. */

import { Badge, Button, Group, Modal, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import { useState } from "react";

import type { CatalogComponent } from "./catalog";
import type { SessionComponent } from "./session";

/** The component's own name, or with the first free `#N` suffix. */
export function freeInstanceName(component: string, components: SessionComponent[]): string {
  const taken = new Set(components.map((item) => item.instance));
  if (!taken.has(component)) return component;
  let number = 2;
  while (taken.has(`${component}#${number}`)) number += 1;
  return `${component}#${number}`;
}

export function AddComponent({
  catalog,
  components,
  onAdd,
}: {
  catalog: CatalogComponent[];
  components: SessionComponent[];
  onAdd: (instance: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<CatalogComponent | null>(null);
  const [instance, setInstance] = useState("");
  const words = search.trim().toLowerCase();
  const found = catalog.filter(
    (component) => !words || `${component.name} ${component.summary ?? ""}`.toLowerCase().includes(words),
  );
  const clash = components.some((item) => item.instance === instance.trim());
  const close = () => {
    setOpened(false);
    setPicked(null);
    setSearch("");
  };
  return (
    <>
      <Button size="xs" variant="light" onClick={() => setOpened(true)} disabled={catalog.length === 0}>
        Add component
      </Button>
      <Modal opened={opened} onClose={close} title="Add a component" size="lg">
        <Stack>
          <TextInput placeholder="search by name or summary" aria-label="Search the catalog" value={search} onChange={(event) => setSearch(event.currentTarget.value)} data-autofocus />
          <ScrollArea.Autosize mah={300}>
            <Stack gap={2} aria-label="Components">
              {found.map((component) => (
                <UnstyledButton
                  key={component.name}
                  p={4}
                  bg={picked?.name === component.name ? "var(--mantine-color-blue-light)" : undefined}
                  onClick={() => {
                    setPicked(component);
                    setInstance(freeInstanceName(component.name, components));
                  }}
                >
                  <Group gap="xs" wrap="nowrap">
                    <Text size="sm" ff="monospace">
                      {component.name}
                    </Text>
                    <Badge size="xs" variant="light" tt="none">
                      {component.kind}
                    </Badge>
                    {component.deprecated && (
                      <Badge size="xs" color="orange" tt="none">
                        deprecated
                      </Badge>
                    )}
                  </Group>
                  {component.summary && (
                    <Text size="xs" c="dimmed">
                      {component.summary}
                    </Text>
                  )}
                </UnstyledButton>
              ))}
              {found.length === 0 && (
                <Text size="sm" c="dimmed">
                  no component matches
                </Text>
              )}
            </Stack>
          </ScrollArea.Autosize>
          {picked && (
            <Group align="flex-end" wrap="nowrap">
              <TextInput
                label="Instance name"
                ff="monospace"
                value={instance}
                onChange={(event) => setInstance(event.currentTarget.value)}
                error={clash ? "the session has a component by this name" : undefined}
                style={{ flex: 1 }}
              />
              <Button
                disabled={clash || !instance.trim()}
                onClick={() => {
                  onAdd(instance.trim());
                  close();
                }}
              >
                Add
              </Button>
            </Group>
          )}
        </Stack>
      </Modal>
    </>
  );
}
