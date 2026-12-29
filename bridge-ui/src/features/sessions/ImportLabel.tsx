/** An import under a label (`pretrained`, not a component's name): nothing says what it brings in until its checkpoint
 * is read, so nothing can be connected to it. Said on its card, with the way to name what it imports instead. */

import { Alert, Button, Group, Select, Text } from "@mantine/core";
import { useState } from "react";

import type { CatalogComponent, CatalogQuery } from "../configs/catalog";
import { useOffered } from "./ImportSource";

export function ImportLabel({ label, checkpoint, query, catalog, onName }: {
  label: string; checkpoint: string; query: CatalogQuery; catalog: CatalogComponent[]; onName: (component: string) => void;
}) {
  const offered = useOffered(checkpoint, query, catalog);
  const [component, setComponent] = useState<string | null>(null);
  return (
    <Alert color="blue" p="xs" title={`${label} is not a component of this project`} aria-label="A labelled import">
      <Text size="sm">As a label it does not say which component is imported, so what it brings in has no name to connect until its
        checkpoint is read. Name the component of the source run instead:</Text>
      <Group gap="xs" mt="xs">
        <Select size="xs" searchable style={{ flex: 1 }} aria-label="Component to import" placeholder="its name in the source run"
          data={offered.components.map(({ name }) => name)} value={component} onChange={setComponent}
          nothingFoundMessage={offered.loading ? "reading the checkpoint…" : offered.problem ?? "nothing matches"} />
        <Button size="xs" disabled={component === null} onClick={() => component && onName(component)}>Import it by this name</Button>
      </Group>
    </Alert>
  );
}
