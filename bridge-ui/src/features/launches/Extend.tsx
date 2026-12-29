/** Extending a mission's finished experiments with changed settings
 * (`naavik extend`): the overrides, one PATH=VALUE a line, and which
 * finished experiments (none picked: every one); what it would do is the
 * operation's to say, by the engine's extension rules. */

import { Button, Group, Modal, MultiSelect, Stack, Textarea } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import type { Model } from "../../api/models";
import { OperationAction } from "../operations/OperationAction";

/** The overrides written one a line (blank lines ignored). */
export function overrideLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

export function ExtendForm({ mission, experiments }: { mission: string; experiments: Model<"ExperimentState">[] }) {
  const [opened, setOpened] = useState(false);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const finished = [...new Set(experiments.filter((item) => item.state === "done").map((item) => item.name))];
  const overrides = overrideLines(text);
  return (
    <>
      <Button size="xs" variant="light" leftSection={<ActionGlyph action="extend" />} onClick={() => setOpened(true)}>
        Extend…
      </Button>
      <Modal opened={opened} onClose={() => setOpened(false)} title="Extend finished experiments" size="lg">
        <Stack gap="xs">
          <Textarea
            label="Overrides"
            description="PATH=VALUE, one a line (session_config.max_iterations=80, component:PATH=VALUE)"
            rows={3}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <MultiSelect
            label="Experiments"
            description="finished ones only"
            placeholder={picked.length ? undefined : "every finished one"}
            data={finished}
            value={picked}
            onChange={setPicked}
            searchable
            clearable
          />
          <Group>
            <OperationAction
              kind="extend"
              label="Extend"
              variant="filled"
              request={{
                mission,
                overrides,
                experiments: picked.length ? picked : null,
              }}
              disabled={overrides.length === 0 || finished.length === 0}
            />
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
