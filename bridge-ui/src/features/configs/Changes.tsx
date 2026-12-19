/** What the edit is: its overrides (exactly what is recorded), its
 * problems (each opens its place), whether it launches as it is (the
 * compiler's every check, as typing settles), and what to do with it:
 * launch it, or save it as a session file. */

import { ActionIcon, Alert, Anchor, Button, Code, Group, List, Loader, Stack, Text, TextInput, Title } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import type { ApiError } from "../../api/client";
import { useDomainChange, useDomainPost } from "../../api/hooks";
import type { Model } from "../../api/models";
import { useDebounced } from "../../ui/debounce";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { OperationAction } from "../operations/OperationAction";
import { changeText, type Override, type Path, type Problem } from "./session";

/** How long typing settles before the edit is checked (a compile). */
export const CHECK_AFTER_MS = 800;

type Edit = Model<"Edit">;

function where(problem: Problem): string {
  return problem.location?.path.length ? problem.location.path.join(".") : "";
}

function ProblemList({ problems, onSelect }: { problems: Problem[]; onSelect: (path: Path) => void }) {
  return (
    <List size="sm" spacing={4} aria-label="Problems">
      {problems.map((problem, index) => (
        <List.Item key={index}>
          {where(problem) ? (
            <Anchor component="button" size="sm" ff="monospace" mr="xs" onClick={() => onSelect(problem.location?.path ?? [])}>
              {where(problem)}
            </Anchor>
          ) : null}
          <Text span size="sm" c="red">
            {problem.message}
          </Text>
        </List.Item>
      ))}
    </List>
  );
}

function Check({ edit, onSelect }: { edit: Edit | null; onSelect: (path: Path) => void }) {
  const settled = useDebounced(edit, CHECK_AFTER_MS);
  const checked = useDomainPost("/api/v1/configs/check", settled === null ? null : { edit: settled });
  const waiting = edit !== settled || checked.isFetching;
  if (edit === null) {
    return (
      <Text size="sm" c="dimmed">
        checked once the edit has no problems
      </Text>
    );
  }
  return (
    <Stack gap={4}>
      <Group gap="xs">
        <Text size="sm" fw={600}>
          Check
        </Text>
        {waiting && <Loader size="xs" aria-label="checking" />}
      </Group>
      {checked.error && <ErrorPanel error={checked.error} title="Check failed" />}
      {checked.data && checked.data.problems.length > 0 && <ProblemList problems={checked.data.problems} onSelect={onSelect} />}
      {checked.data && checked.data.problems.length === 0 && (
        <>
          <Text size="sm" c="green">
            launches as it is:
          </Text>
          <List size="xs" aria-label="What launching would do">
            {checked.data.would_do.map((line) => (
              <List.Item key={line}>
                <Code>{line}</Code>
              </List.Item>
            ))}
          </List>
        </>
      )}
    </Stack>
  );
}

function suggestedTarget(baseFile: string): string {
  return baseFile.replace(/(\.ya?ml)$/, "-edited$1");
}

type Saved = Model<"Saved">;

/** Save the edit into its own file (as read: `baseSha256`), or as a copy at
 * a path typed in. A file is only ever replaced with the hash it had when
 * read: the base's, or the copy's as this box last wrote it, so saving the
 * copy again replaces it. */
function SaveAs({ edit, baseFile, baseSha256, onSaved }: {
  edit: Edit | null;
  baseFile: string;
  baseSha256: string;
  onSaved: (saved: Saved) => void;
}) {
  const [target, setTarget] = useState(suggestedTarget(baseFile));
  const save = useDomainChange("/api/v1/configs");
  // The copy as this box last wrote it: its hash lets the next save replace it.
  const [copy, setCopy] = useState<Saved | null>(null);
  const write = (path: string, expected: string | null) =>
    edit && save.mutate({ edit, target: path, expected_sha256: expected }, {
      onSuccess: (saved) => {
        if (saved.path !== baseFile) setCopy(saved);
        onSaved(saved);
      },
    });
  const copyTarget = target.trim();
  return (
    <Stack gap={4}>
      <Group gap="xs" wrap="nowrap">
        <Button size="xs" leftSection={<ActionGlyph action="save" />} disabled={edit === null} loading={save.isPending && save.variables?.target === baseFile}
          onClick={() => write(baseFile, baseSha256)}>
          Save
        </Button>
        <Text size="xs" c="dimmed" ff="monospace" truncate="start" style={{ minWidth: 0 }}>{baseFile}</Text>
      </Group>
      <Group gap="xs" align="flex-end" wrap="nowrap">
        <TextInput
          size="xs"
          label="Or save a copy as"
          ff="monospace"
          value={target}
          onChange={(event) => {
            setTarget(event.currentTarget.value);
            save.reset();
          }}
          style={{ flex: 1 }}
        />
        <Button size="xs" variant="light" disabled={edit === null || !copyTarget || copyTarget === baseFile}
          loading={save.isPending && save.variables?.target === copyTarget}
          onClick={() => write(copyTarget, copy?.path === copyTarget ? copy.sha256 : null)}>
          Save copy
        </Button>
      </Group>
      {save.error && <ErrorPanel error={save.error as ApiError} title="Not saved" />}
      {save.data && (
        <Text size="sm">
          saved:{" "}
          <AnchorLink to="/configs/$" params={{ _splat: save.data.path }} ff="monospace" size="sm">
            {save.data.path}
          </AnchorLink>
        </Text>
      )}
    </Stack>
  );
}

export function Changes({
  edit,
  baseFile,
  baseSha256,
  overrides,
  problems,
  refused,
  onReset,
  onSelect,
  onSaved,
}: {
  /** The edit as the bridge takes it. */
  edit: Edit;
  baseFile: string;
  /** The base file's hash as read: saving into it replaces only that. */
  baseSha256: string;
  /** A file was written (the base itself, or a copy). */
  onSaved: (saved: Saved) => void;
  overrides: Override[];
  /** The edit's problems now (none: it applies). */
  problems: Problem[];
  /** The bridge refused the edit itself (a value that is not its type). */
  refused: ApiError | null;
  onReset: (address: string) => void;
  onSelect: (path: Path) => void;
}) {
  const applies = problems.length === 0 && refused === null;
  const ready = applies ? edit : null;
  return (
    <Stack aria-label="Changes">
      <Title order={5}>Changes</Title>
      {overrides.length === 0 ? (
        <Text size="sm" c="dimmed">
          none yet: the base as it is
        </Text>
      ) : (
        <List size="sm" spacing={2} aria-label="Overrides">
          {overrides.map((override) => (
            <List.Item key={override.path}>
              <Group gap={4} wrap="nowrap">
                <Code>
                  {override.path} = {changeText(override)}
                </Code>
                <ActionIcon variant="subtle" size="xs" aria-label={`reset ${override.path}`} onClick={() => onReset(override.path)}>
                  ↺
                </ActionIcon>
              </Group>
            </List.Item>
          ))}
        </List>
      )}
      {refused && (
        <Alert color="red" title="Could not read the file">
          <ProblemList problems={refused.problems.length ? refused.problems : [{ message: refused.message, kind: "other", location: null }]} onSelect={onSelect} />
        </Alert>
      )}
      {problems.length > 0 && (
        <Alert color="red" title="Problems">
          <ProblemList problems={problems} onSelect={onSelect} />
        </Alert>
      )}
      <Check edit={ready} onSelect={onSelect} />
      <Group>
        <OperationAction kind="launch" request={{ edit }} label="Launch" variant="filled" disabled={!applies} />
      </Group>
      <SaveAs edit={ready} baseFile={baseFile} baseSha256={baseSha256} onSaved={onSaved} />
    </Stack>
  );
}
