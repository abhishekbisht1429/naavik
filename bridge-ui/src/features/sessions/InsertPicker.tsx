/** What to insert on the canvas: every registered component, searched by
 * name and summary, in a section per category (steps, hooks, resources;
 * or only one, when a pin asks for it), the project's components apart
 * from the framework's. Picking one is all it asks. */

import { Badge, Divider, Group, Modal, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import { useState } from "react";

import type { CatalogComponent } from "../configs/catalog";
import { type Category, categoryOf } from "./wiring";

const SECTIONS: [Category, string, string][] = [
  ["step", "Steps", "blue"],
  ["hook", "Hooks", "grape"],
  ["resource", "Resources", "teal"],
];

const ORIGINS: [string, string][] = [
  ["project", "Project components"],
  ["framework", "Framework components"],
];

export function InsertPicker({ opened, catalog, only, onPick, onClose }: {
  opened: boolean;
  catalog: CatalogComponent[];
  /** Only this category (a pin's). */
  only?: Category;
  onPick: (component: CatalogComponent) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const words = search.trim().toLowerCase();
  const found = catalog.filter(
    (component) => !component.deprecated && (!words || `${component.name} ${component.summary ?? ""}`.toLowerCase().includes(words)),
  );
  return (
    <Modal opened={opened} onClose={onClose} size="lg" title={only ? `Insert a ${only}` : "Insert a component"}>
      <Stack gap="sm">
        <TextInput placeholder="Search by name or what it does" value={search} onChange={(event) => setSearch(event.currentTarget.value)}
          data-autofocus aria-label="Search components" />
        <ScrollArea.Autosize mah="60vh">
          <Stack gap="md">
            {SECTIONS.filter(([category]) => !only || category === only).map(([category, title, colour]) => {
              const inSection = found.filter((component) => categoryOf(component.kind) === category);
              if (inSection.length === 0) return null;
              return (
                <Stack key={category} gap={6} aria-label={title}>
                  <Group gap={6}>
                    <Badge color={colour} variant="filled" size="sm">{title}</Badge>
                    <Text size="xs" c="dimmed">{inSection.length}</Text>
                  </Group>
                  {ORIGINS.map(([origin, heading]) => {
                    const ofOrigin = inSection.filter((component) => component.origin === origin);
                    if (ofOrigin.length === 0) return null;
                    return (
                      <Stack key={origin} gap={2} pl="sm" aria-label={`${title}: ${heading}`}>
                        <Divider label={heading} labelPosition="left" />
                        {ofOrigin.map((component) => (
                          <UnstyledButton key={component.name} onClick={() => onPick(component)} aria-label={`Insert ${component.name}`}
                            p={4} style={{ borderLeft: `3px solid var(--mantine-color-${colour}-5)`, paddingLeft: 8 }}>
                            <Text size="sm" ff="monospace" fw={600}>{component.name}</Text>
                            {component.summary && <Text size="xs" c="dimmed">{component.summary}</Text>}
                          </UnstyledButton>
                        ))}
                      </Stack>
                    );
                  })}
                </Stack>
              );
            })}
          </Stack>
        </ScrollArea.Autosize>
      </Stack>
    </Modal>
  );
}
