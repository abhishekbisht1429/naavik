/** The whole session as YAML, edited as text: applied, the bridge reads
 * it back as the fewest overrides over the base, which become the edit;
 * not yet applied, it follows the edit as the form changes it. */

import { yaml } from "@codemirror/lang-yaml";
import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { basicSetup, EditorView } from "codemirror";
import { useEffect, useMemo, useRef, useState } from "react";

import { useDomainChange } from "../../api/hooks";
import type { Model } from "../../api/models";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { styleNonce } from "../../ui/nonce";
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
  const place = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const apply = useDomainChange("/api/v1/configs/overrides");

  useEffect(() => {
    if (!place.current) return;
    const editor = new EditorView({
      doc: shown,
      parent: place.current,
      extensions: [
        basicSetup,
        yaml(),
        EditorView.cspNonce.of(styleNonce()),
        EditorView.contentAttributes.of({ "aria-label": "The session as YAML" }),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || update.transactions.every((item) => item.isUserEvent("follow"))) return;
          setText(update.state.doc.toString());
          setChanged(true);
        }),
      ],
    });
    view.current = editor;
    return () => editor.destroy();
    // Made once, with the text as it is then; it follows the edit below.
  }, []);

  // Not changed here: follow the edit as the form makes it.
  useEffect(() => {
    const editor = view.current;
    if (changed || !editor || editor.state.doc.toString() === shown) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: shown }, userEvent: "follow" });
    setText(shown);
  }, [shown, changed]);

  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">
        The session the edit makes. Change it and apply: the edit becomes the fewest overrides that make it from the
        base (comments are not kept: the base file is not rewritten).
      </Text>
      <div ref={place} />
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
