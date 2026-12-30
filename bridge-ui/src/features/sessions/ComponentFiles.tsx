/** Where a component's settings and code live, in its dialog: the YAML
 * files its entry is read from (and at which key), and the Python file its
 * class is defined in. */

import { ActionIcon, CopyButton, Group, Stack, Text, Tooltip } from "@mantine/core";

/** `path` relative to `root` when inside it, else as it is. */
export function relativeTo(root: string | undefined, path: string): string {
  if (!root) return path;
  const base = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Group gap="xs" wrap="nowrap" align="baseline" aria-label={label}>
      <Text size="xs" fw={600} w={110} style={{ flexShrink: 0 }}>{label}</Text>
      <Stack gap={0} style={{ minWidth: 0 }}>{children}</Stack>
    </Group>
  );
}

const Mono = ({ children }: { children: React.ReactNode }) => (
  <Text size="xs" ff="monospace" style={{ overflowWrap: "anywhere" }}>{children}</Text>
);

export function ComponentFiles({ entry, restored = false, files, sessionFile, unwritten, sourceFile, implementation, repository }: {
  /** The entry's address in the session (`optimizer`, `hooks.timer`); none: not in the session's files. */
  entry: string | null;
  /** Brought in from a checkpoint with another component: no file configures it. */
  restored?: boolean;
  /** The files its values are read from. */
  files: string[];
  sessionFile: string;
  /** Not written yet: `entry` is where its first value goes. */
  unwritten: boolean;
  /** The file defining its class; null: Python cannot tell (defined at run time). */
  sourceFile: string | null | undefined;
  /** Its class, dotted. */
  implementation: string | undefined;
  /** The repository's root, for showing a source file relative to it. */
  repository: string | undefined;
}) {
  // The session's own file first, then the shared ones it includes.
  const read = files.length > 0 ? [...files].sort((a, b) => Number(b === sessionFile) - Number(a === sessionFile)) : [sessionFile];
  return (
    <Stack gap={4}>
      <Row label="Configured in">
        {restored ? (
          <Text size="xs" c="dimmed">No file: its settings come from the checkpoint.</Text>
        ) : entry === null ? (
          <Text size="xs" c="dimmed">No file: the session builds it with its defaults.</Text>
        ) : unwritten ? (
          <Text size="xs" c="dimmed">
            Not written to a file yet; the first change writes it to <Text span ff="monospace" inherit>{sessionFile}</Text>{" "}
            at <Text span ff="monospace" inherit>{entry}</Text>.
          </Text>
        ) : (
          read.map((file) => <Mono key={file}>{file} · {entry}</Mono>)
        )}
      </Row>
      {(sourceFile !== undefined || implementation) && (
        <Row label="Implemented in">
          {sourceFile ? (
            <Group gap={4} wrap="nowrap">
              <Tooltip label={sourceFile} multiline maw={480}>
                <Text size="xs" ff="monospace" style={{ overflowWrap: "anywhere" }}>{relativeTo(repository, sourceFile)}</Text>
              </Tooltip>
              <CopyButton value={sourceFile}>
                {({ copied, copy }) => (
                  <ActionIcon size="xs" variant="subtle" aria-label="Copy the source file's path" onClick={copy}>
                    {copied ? "✓" : "⧉"}
                  </ActionIcon>
                )}
              </CopyButton>
            </Group>
          ) : (
            <Text size="xs" c="dimmed">No source file (defined while the program runs).</Text>
          )}
          {implementation && <Text size="xs" c="dimmed" ff="monospace">{implementation}</Text>}
        </Row>
      )}
    </Stack>
  );
}
