/** A target's star, tags and note, where a mission, experiment or run is
 * shown: a star to toggle and its tags in a table, and the whole of them,
 * editable, on its own page. */

import { ActionIcon, type ActionIconProps, Badge, Button, CloseButton, Group, Stack, Text, Textarea, TextInput, Tooltip } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { annotationsOf, type Target, useAnnotate, useAnnotations } from "./annotations";

/** Who the target is, for labels: `mission`, `mission experiment`, or `run`. */
export function targetLabel(target: Target): string {
  return "run" in target ? target.run : [target.mission, target.experiment].filter(Boolean).join(" ");
}

/** `size`: the icon button's (Mantine's; its default left out). */
export function StarToggle({ target, size }: { target: Target; size?: ActionIconProps["size"] }) {
  const all = useAnnotations();
  const { annotate, isPending } = useAnnotate();
  const starred = annotationsOf(all, target).starred;
  const label = `${starred ? "Unstar" : "Star"} ${targetLabel(target)}`;
  return (
    <Tooltip label={starred ? "Starred" : "Star it"}>
      <ActionIcon
        variant="subtle"
        size={size}
        color={starred ? "yellow" : "gray"}
        aria-label={label}
        aria-pressed={starred}
        loading={isPending}
        onClick={() => void annotate(target, "star", null, !starred)}
      >
        {starred ? "★" : "☆"}
      </ActionIcon>
    </Tooltip>
  );
}

export function TagBadges({ target }: { target: Target }) {
  const tags = annotationsOf(useAnnotations(), target).tags;
  return (
    <Group gap={4} aria-label={`Tags of ${targetLabel(target)}`}>
      {tags.map((tag) => (
        <Badge key={tag} variant="light" tt="none" size="sm">
          {tag}
        </Badge>
      ))}
    </Group>
  );
}

/** Its star, tags (added and removed) and note (saved and cleared).
 * `compact`: the note's editor only when it is asked for. */
export function AnnotationBar({ target, compact = false }: { target: Target; compact?: boolean }) {
  const now = annotationsOf(useAnnotations(), target);
  const change = useAnnotate();
  const [tag, setTag] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const shownNote = note ?? now.note ?? "";
  const close = () => {
    setNote(null);
    setEditing(false);
  };
  const addTag = () => {
    if (tag.trim()) void change.annotate(target, "tag", tag.trim(), true).then(() => setTag(""));
  };
  return (
    <Stack gap="xs" aria-label={`Annotations of ${targetLabel(target)}`}>
      <Group gap="xs">
        <StarToggle target={target} />
        {now.tags.map((item) => (
          <Badge
            key={item}
            variant="light"
            tt="none"
            rightSection={<CloseButton size="xs" aria-label={`Remove the tag ${item}`} onClick={() => void change.annotate(target, "tag", item, false)} />}
          >
            {item}
          </Badge>
        ))}
        <TextInput
          size="xs"
          placeholder="add a tag"
          aria-label={`A tag for ${targetLabel(target)}`}
          value={tag}
          onChange={(event) => setTag(event.currentTarget.value)}
          onKeyDown={(event) => event.key === "Enter" && addTag()}
          w={160}
        />
        {compact && !editing && (
          <>
            {now.note && <Text size="sm">{now.note}</Text>}
            <Button size="xs" variant="subtle" onClick={() => setEditing(true)}>
              {now.note ? "Edit note" : "Add note"}
            </Button>
          </>
        )}
      </Group>
      {(!compact || editing) && <Group align="end" gap="xs">
        <Textarea
          size="xs"
          rows={2}
          label="Note"
          placeholder="why it matters, what to try next"
          value={shownNote}
          onChange={(event) => setNote(event.currentTarget.value)}
          w={480}
          maw="100%"
        />
        <Button
          size="xs"
          variant="light"
          leftSection={<ActionGlyph action="save" />}
          disabled={note === null || !note.trim() || note === now.note}
          onClick={() => void change.annotate(target, "note", note, true).then(close)}
        >
          Save note
        </Button>
        {now.note && (
          <Button size="xs" variant="subtle" color="red" onClick={() => void change.annotate(target, "note", null, false).then(close)}>
            Clear note
          </Button>
        )}
        {compact && (
          <Button size="xs" variant="subtle" color="gray" onClick={close}>
            Close
          </Button>
        )}
      </Group>}
      {change.error && <ErrorPanel error={change.error} />}
      {now.changed && (
        <Text size="xs" c="dimmed">
          kept on this machine, apart from the records
        </Text>
      )}
    </Stack>
  );
}
