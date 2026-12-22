/** Add a component from the catalog, in the same picker the canvas inserts
 * with (new components only): named by its registered name and a suffix,
 * put under the group the catalog says lists it when the session has that
 * group, else at the top level. */

import { Button } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { InsertPicker } from "../sessions/InsertPicker";
import type { CatalogComponent, OptionalComponent } from "./catalog";
import { type ConfigNode, nodeAt, type Path, type SessionComponent } from "./session";

export { freeInstanceName } from "./InstanceName";

/** Where `instance` of `component` goes in `session`: in its group when the
 * session has that group as a mapping, else at the top level. */
export function placeOf(component: CatalogComponent, instance: string, session: ConfigNode): Path {
  return nodeAt(session, [component.group])?.kind === "mapping" ? [component.group, instance] : [instance];
}

export function AddComponent({
  catalog,
  unavailable,
  elsewhere,
  components,
  session,
  onAdd,
}: {
  catalog: CatalogComponent[];
  unavailable?: OptionalComponent[];
  elsewhere?: { sessionType: string; names: string[] } | null;
  components: SessionComponent[];
  session: ConfigNode;
  /** Add an empty entry at `path`. */
  onAdd: (path: Path) => void;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <Button size="xs" variant="light" leftSection={<ActionGlyph action="insert" />} onClick={() => setOpened(true)} disabled={catalog.length === 0}>
        Add component
      </Button>
      <InsertPicker
        opened={opened}
        catalog={catalog}
        unavailable={unavailable}
        elsewhere={elsewhere}
        components={components}
        placement={(component, instance) => placeOf(component, instance, session).length > 1
          ? `goes under ${component.group}:, as the session lists its ${component.group} there`
          : `goes at the top level (the session has no ${component.group}: group)`}
        onPick={(component, instance) => {
          onAdd(placeOf(component, instance, session));
          setOpened(false);
        }}
        onClose={() => setOpened(false)}
      />
    </>
  );
}
