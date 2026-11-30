/** The whole session as YAML, edited as text: applied, the bridge reads
 * it back as the fewest overrides over the base, which become the edit;
 * not yet applied, it follows the edit as the form changes it. */

import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { useDomainChange } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ErrorPanel } from "../../ui/ErrorPanel";
import YamlEditor from "../../ui/YamlEditor";
import { type ConfigNode, type Override, sessionYaml } from "./session";

export default function YamlView({
  session,
  edit,
  onApply,
}: {
  session: ConfigNode;
  /** The edit whose base the text is read over. */
  edit: Model<"Edit">;
  onApply: (overrides: Override[]) => void;
}) {
  const shown = useMemo(() => sessionYaml(session), [session]);
  const [text, setText] = useState(shown);
  const [changed, setChanged] = useState(false);
  const apply = useDomainChange("/api/v1/configs/overrides");

  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">
        The session the edit makes. Change it and apply: the edit becomes the fewest overrides that make it from the
        base (comments are not kept: the base file is not rewritten).
      </Text>
      {/* Not changed here, it follows the edit as the form makes it. */}
      <YamlEditor
        value={changed ? text : shown}
        label="The session as YAML"
        onChange={(next) => {
          setText(next);
          setChanged(true);
        }}
      />
      {apply.error && <ErrorPanel error={apply.error} title="It was not applied" />}
      {changed && (
        <Alert color="blue" p="xs">
          <Group justify="space-between">
            <Text size="sm">Changed here, not applied yet.</Text>
            <Group gap="xs">
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  setChanged(false);
                  apply.reset();
                }}
              >
                Discard
              </Button>
              <Button
                size="xs"
                loading={apply.isPending}
                onClick={() =>
                  apply.mutate(
                    { edit, yaml: text },
                    {
                      onSuccess: (answer) => {
                        onApply(answer.overrides);
                        setChanged(false);
                      },
                    },
                  )
                }
              >
                Apply
              </Button>
            </Group>
          </Group>
        </Alert>
      )}
    </Stack>
  );
}
