/** Cancels some of a launch's active experiments: each ticked one's job alone, the others going on. */

import { Button, Checkbox, Modal, ScrollArea, Stack, Text } from "@mantine/core";
import { useState } from "react";

import type { Model } from "../../api/models";
import { ActionGlyph } from "../../ui/actionIcons";
import { stateLabel } from "../../ui/StateBadge";
import { OperationAction } from "../operations/OperationAction";
import { isActive } from "./status";

export function CancelSome({ mission, experiments }: { mission: string; experiments: Model<"ExperimentState">[] }) {
  const [opened, setOpened] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const active = experiments.filter(isActive);
  // One ended since it was ticked is not sent.
  const ticked = picked.filter((name) => active.some((row) => row.name === name));
  return (
    <>
      <Button size="xs" variant="light" color="red" leftSection={<ActionGlyph action="cancel" />} disabled={active.length === 0}
        onClick={() => { setPicked([]); setOpened(true); }}>
        Cancel some…
      </Button>
      <Modal opened={opened} onClose={() => setOpened(false)} title="Cancel some experiments" size="lg">
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            Each one ticked is stopped; the others keep running. A cancelled experiment can be resumed from its
            own page once its job has ended, whatever the others do.
          </Text>
          <Checkbox.Group value={ticked} onChange={setPicked} label="Active experiments">
            <ScrollArea.Autosize mah={320} mt="xs">
              <Stack gap={6}>
                {active.map((row) => (
                  <Checkbox key={row.name} value={row.name} label={
                    <Text span size="sm"><Text span ff="monospace" inherit>{row.name}</Text> <Text span c="dimmed" inherit>· {stateLabel(row.state)}</Text></Text>
                  } />
                ))}
              </Stack>
            </ScrollArea.Autosize>
          </Checkbox.Group>
          <OperationAction kind="cancel" request={{ mission, experiments: ticked }} variant="filled" color="red"
            label={ticked.length === 0 ? "Cancel ticked experiments" : ticked.length === 1 ? "Cancel 1 experiment" : `Cancel ${ticked.length} experiments`}
            disabled={ticked.length === 0} disabledReason="Tick the experiments to cancel" />
        </Stack>
      </Modal>
    </>
  );
}
